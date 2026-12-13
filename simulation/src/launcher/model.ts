/**
 * Builds a launcher model from a design: loads (or generates) the CAD, maps it into the launcher
 * and robot frames, gives every part its material and mass, fits a cylinder to every spinning
 * part, and computes each wheel group's inertia from the CAD and the materials.
 *
 * The model is in the ROBOT frame (inches converted to metres; z = 0 is the floor). Shots are
 * simulated in the robot frame (the robot stands still and level); the HIVE is brought into it.
 */
import { join } from "node:path";
import { loadCad, UNIT_SCALE } from "../cad/load.ts";
import { fitWheel, inertiaAbout, massProperties, transformPositions, type Mat4, type PartMesh, type WheelFit } from "../cad/mesh.ts";
import { material, printedDensity, type Material } from "../physics/materials.ts";
import { motorSpec, type MotorSpec } from "../physics/motor.ts";
import { buildTriMesh, type TriMesh } from "../physics/trimesh.ts";
import type { V3 } from "../field/geometry.ts";
import { globMatch, loadDesign, type Axis, type LauncherDesign, type LoadedDesign, type PartRule } from "./design.ts";
import { generate } from "./parametric.ts";

const IN = 0.0254;

export interface ModelPart {
  name: string;
  material: Material;
  /** Wheel group, or null for a static part. */
  wheel: string | null;
  contact: boolean;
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
  motor: MotorSpec;
  /** Wheel speed / motor speed. */
  ratio: number;
  /** +1/-1: wheel omega about `axis` = sign x ratio x motor omega (positive motor = launching). */
  sign: 1 | -1;
  pidf?: { p: number; i: number; d: number; f: number };
}

export interface LauncherModel {
  loaded: LoadedDesign;
  design: LauncherDesign;
  parts: ModelPart[];
  /** Static contact mesh (robot frame) and its materials. */
  staticMesh: TriMesh;
  staticMaterials: Material[];
  wheels: ModelWheel[];
  /** Ball feed (robot frame). */
  feed: { pos: V3; vel: V3 };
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
  const unit = d.cad.generate ? 1 : d.cad.file?.match(/\.(glb|gltf)$/i) ? 1 : (UNIT_SCALE[d.cad.units ?? "mm"] ?? 0.001);
  if (d.cad.generate) {
    const g = generate(d.cad.generate);
    cadParts = g.parts;
    generatedFeed = g.feed;
  } else {
    const files = d.cad.files ?? [d.cad.file!];
    cadParts = files.flatMap((f) => loadCad(join(loaded.dir, f), d.cad.units ?? "mm"));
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
  // column-major 4x4 for CAD-units -> robot metres (the CAD scale folded in)
  const toRobotCad: Mat4 = [M[0]![0]! * unit, M[1]![0]! * unit, M[2]![0]! * unit, 0, M[0]![1]! * unit, M[1]![1]! * unit, M[2]![1]! * unit, 0, M[0]![2]! * unit, M[1]![2]! * unit, M[2]![2]! * unit, 0, t[0]!, t[1]!, t[2]!, 1];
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
    parts.push({ name: cp.name, material: mat, wheel: rule.wheel ?? null, contact: rule.contact ?? true, mass, massFrom, volume: mp.volume, closed: mp.closed, mesh });
  }
  if (unmatched.length) warnings.push(`no part rule matches ${unmatched.length} part(s), left out: ${unmatched.slice(0, 8).join(", ")}${unmatched.length > 8 ? ", ..." : ""} (add a rule, e.g. match: "*")`);

  // ---- static contact mesh
  const staticParts = parts.filter((p) => !p.wheel && p.contact);
  const staticMaterials: Material[] = [];
  const matIndex = (mm: Material) => {
    let i = staticMaterials.indexOf(mm);
    if (i < 0) i = staticMaterials.push(mm) - 1;
    return i;
  };
  const staticMesh = buildTriMesh(staticParts.map((p) => ({ positions: p.mesh.positions, indices: p.mesh.indices, material: matIndex(p.material) })), 0.015);

  // ---- feed (launcher frame mm -> robot)
  const feedSpec = { atMm: d.feed?.atMm ?? generatedFeed?.atMm, velocityMs: d.feed?.velocityMs ?? generatedFeed?.velocityMs };
  if (!feedSpec.atMm || !feedSpec.velocityMs) throw new Error(`${d.name}: feed.atMm and feed.velocityMs are required`);
  const fa = feedSpec.atMm.map((v) => v / 1000);
  const feedPos: V3 = { x: toRobot[0]! * fa[0]! + toRobot[4]! * fa[1]! + toRobot[12]!, y: toRobot[1]! * fa[0]! + toRobot[5]! * fa[1]! + toRobot[13]!, z: fa[2]! + toRobot[14]! };
  const fv = feedSpec.velocityMs;
  const faS = feedSpec.atMm;
  const feedVel: V3 = { x: c * fv[0] - s * fv[1], y: s * fv[0] + c * fv[1], z: fv[2] };

  // ---- wheels
  const wheels: ModelWheel[] = [];
  for (const [name, g] of Object.entries(d.wheels)) {
    const members = parts.filter((p) => p.wheel === name);
    if (!members.length) {
      warnings.push(`wheel "${name}": no CAD part is assigned to it`);
      continue;
    }
    const contactParts = members.filter((p) => p.contact);
    const fits = contactParts.map((p) => ({ ...fitWheel(p.mesh, axisHints.get(p.name)), part: p.name, material: p.material }));
    const ref = fits[0] ?? fitWheel(members[0]!.mesh, axisHints.get(members[0]!.name));
    for (const f of fits) if (f.roundness > 0.05) warnings.push(`${f.part}: not round about its fitted axis (roundness ${f.roundness.toFixed(2)}); give axis in its part rule`);
    // one axis for the group: the reference cylinder's (others are made parallel and on it)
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
      inertia += density * inertiaAbout(mp, [center.x, center.y, center.z], axis);
    }
    if (inertia <= 0) warnings.push(`wheel "${name}": zero inertia (give massG or extraInertia)`);
    const motor = motorSpec(g.motor);
    // direction: positive motor speed pulls the fed ball in (surface velocity along the feed velocity)
    const ref0 = fits[0] ?? { center: ref.center, radius: ref.radius };
    const q = { x: feedPos.x - ref0.center[0], y: feedPos.y - ref0.center[1], z: feedPos.z - ref0.center[2] };
    const sAx = q.x * axis[0] + q.y * axis[1] + q.z * axis[2];
    const rad = { x: q.x - sAx * axis[0], y: q.y - sAx * axis[1], z: q.z - sAx * axis[2] };
    // surface velocity direction for positive omega at that point: axis x radial
    const sv = { x: axis[1] * rad.z - axis[2] * rad.y, y: axis[2] * rad.x - axis[0] * rad.z, z: axis[0] * rad.y - axis[1] * rad.x };
    let sign: 1 | -1 = sv.x * feedVel.x + sv.y * feedVel.y + sv.z * feedVel.z >= 0 ? 1 : -1;
    if (g.direction === "reverse") sign = sign === 1 ? -1 : 1;
    wheels.push({ name, cylinders: fits, axis: { x: axis[0], y: axis[1], z: axis[2] }, center, inertia, motor, ratio: g.ratio ?? 1, sign, pidf: g.pidf });
  }

  return { loaded, design: d, parts, staticMesh, staticMaterials, wheels, feed: { pos: feedPos, vel: feedVel }, toRobot, warnings, unmatched };
}

function norm(a: [number, number, number]): [number, number, number] {
  const l = Math.hypot(a[0], a[1], a[2]);
  return [a[0] / l, a[1] / l, a[2] / l];
}

/** Wheel surface speed (m/s) of a group at a motor speed in ticks/s. */
export function surfaceSpeed(w: ModelWheel, tps: number): number {
  const motorRad = (tps / w.motor.ticksPerRev) * 2 * Math.PI;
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
    L.push(`    ${w.name}: inertia ${(w.inertia * 1e6).toFixed(0)} kg mm^2 at the wheel (+ motor rotor ${((w.motor.reflectedInertia / (w.ratio * w.ratio)) * 1e6).toFixed(0)}), ${w.motor.name}, ratio ${w.ratio}, axis (${[w.axis.x, w.axis.y, w.axis.z].map((v) => v.toFixed(2)).join(", ")}), direction ${w.sign > 0 ? "+" : "-"}`);
  }
  L.push(`  feed: ball at (${[mdl.feed.pos.x, mdl.feed.pos.y, mdl.feed.pos.z].map((v) => (v / IN).toFixed(2)).join(", ")}) in (robot frame), ${Math.hypot(mdl.feed.vel.x, mdl.feed.vel.y, mdl.feed.vel.z).toFixed(2)} m/s`);
  L.push(`  static mesh: ${mdl.staticMesh.count} triangles`);
  for (const w of mdl.warnings) L.push(`  warning: ${w}`);
  return L.join("\n");
}
