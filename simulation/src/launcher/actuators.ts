/**
 * Launcher actuators that are not in the CAD: servos that move parts (a back wall set for NECTAR
 * or POLLEN) and a turret. Poses their parts for a shot, and measures the load the ball puts on
 * each servo.
 *
 * Shots are simulated in the turret's frame: the robot frame with the turret at centre. Turning the
 * turret by theta is the same as turning everything else (the HIVE, the parts that stay with the
 * robot, a fixed feed) by -theta about the turret's axis, so the launcher's own meshes never move.
 */
import type { V3 } from "../field/geometry.ts";
import type { BallKind } from "../physics/ball.ts";
import type { StaticBody } from "../physics/ballworld.ts";
import type { Material } from "../physics/materials.ts";
import { buildTriMesh } from "../physics/trimesh.ts";
import { servoTravelS } from "../physics/servo.ts";
import type { PartMesh } from "../cad/mesh.ts";
import type { LauncherModel, ModelServo } from "./model.ts";

const DEG = Math.PI / 180;

/** The servo's position for an element (an override wins; no position: where the CAD drew it). */
export function servoPosition(sv: ModelServo, element: BallKind, overrides?: Record<string, number>): number {
  return overrides?.[sv.name] ?? sv.positions[element] ?? sv.cadPosition;
}

/** Rotation of p about an axis (unit) through a pivot, by angle a (rad). */
export function rotateAbout(p: V3, axis: V3, pivot: V3, a: number): V3 {
  const x = p.x - pivot.x, y = p.y - pivot.y, z = p.z - pivot.z;
  const c = Math.cos(a), s = Math.sin(a);
  const d = axis.x * x + axis.y * y + axis.z * z;
  const cx = axis.y * z - axis.z * y, cy = axis.z * x - axis.x * z, cz = axis.x * y - axis.y * x;
  return {
    x: pivot.x + x * c + cx * s + axis.x * d * (1 - c),
    y: pivot.y + y * c + cy * s + axis.y * d * (1 - c),
    z: pivot.z + z * c + cz * s + axis.z * d * (1 - c),
  };
}

/** How a servo at `position` moves its parts from where the CAD drew them: a point map. */
export function servoMotion(sv: ModelServo, position: number): (p: V3) => V3 {
  const servoDeg = (position - sv.cadPosition) * sv.spec.rangeDeg;
  const m = sv.motion;
  if (m.kind === "rotate") {
    const a = servoDeg * m.ratio * DEG;
    return (p) => rotateAbout(p, m.axis, m.pivot, a);
  }
  const d = servoDeg * m.mPerServoDeg;
  return (p) => ({ x: p.x + m.dir.x * d, y: p.y + m.dir.y * d, z: p.z + m.dir.z * d });
}

function mapMesh(mesh: PartMesh, f: (p: V3) => V3): PartMesh {
  const P = mesh.positions;
  const out = new Float64Array(P.length);
  for (let i = 0; i < P.length; i += 3) {
    const q = f({ x: P[i]!, y: P[i + 1]!, z: P[i + 2]! });
    out[i] = q.x;
    out[i + 1] = q.y;
    out[i + 2] = q.z;
  }
  return { name: mesh.name, positions: out, indices: mesh.indices };
}

function body(name: string, parts: { mesh: PartMesh; material: Material }[]): StaticBody {
  const materials: Material[] = [];
  const idx = (m: Material) => {
    let i = materials.indexOf(m);
    if (i < 0) i = materials.push(m) - 1;
    return i;
  };
  const mesh = buildTriMesh(parts.map((p) => ({ positions: p.mesh.positions, indices: p.mesh.indices, material: idx(p.material) })), 0.015);
  return { name, mesh, materials };
}

const CACHE = new WeakMap<LauncherModel, Map<string, StaticBody>>();
function cached(mdl: LauncherModel, key: string, make: () => StaticBody): StaticBody {
  let m = CACHE.get(mdl);
  if (!m) CACHE.set(mdl, (m = new Map()));
  let b = m.get(key);
  if (!b) {
    if (m.size > 64) m.clear();
    m.set(key, (b = make()));
  }
  return b;
}

/** One contact body per servo with parts, posed for the element (turret frame). */
export function servoBodies(mdl: LauncherModel, element: BallKind, overrides?: Record<string, number>): { servo: ModelServo; position: number; body: StaticBody }[] {
  return mdl.servos
    .filter((sv) => sv.parts.length)
    .map((sv) => {
      const position = servoPosition(sv, element, overrides);
      const f = servoMotion(sv, position);
      return { servo: sv, position, body: cached(mdl, `servo:${sv.name}:${position}`, () => body(`servo:${sv.name}`, sv.parts.map((p) => ({ mesh: mapMesh(p.mesh, f), material: p.material })))) };
    });
}

/** Map from the robot frame to the turret frame (and back) for a turret angle (deg). */
export function turretFrame(mdl: LauncherModel, turretDeg: number): { toTurret: (p: V3) => V3; toTurretVec: (v: V3) => V3; toRobot: (p: V3) => V3; toRobotVec: (v: V3) => V3 } {
  const t = mdl.turret;
  if (!t || turretDeg === 0) {
    // copies: callers keep the result while the ball moves on
    const id = (p: V3) => ({ x: p.x, y: p.y, z: p.z });
    return { toTurret: id, toTurretVec: id, toRobot: id, toRobotVec: id };
  }
  const a = turretDeg * DEG;
  const c = Math.cos(a), s = Math.sin(a);
  const px = t.pivot.x, py = t.pivot.y;
  return {
    toTurret: (p) => ({ x: px + c * (p.x - px) + s * (p.y - py), y: py - s * (p.x - px) + c * (p.y - py), z: p.z }),
    toTurretVec: (v) => ({ x: c * v.x + s * v.y, y: -s * v.x + c * v.y, z: v.z }),
    toRobot: (p) => ({ x: px + c * (p.x - px) - s * (p.y - py), y: py + s * (p.x - px) + c * (p.y - py), z: p.z }),
    toRobotVec: (v) => ({ x: c * v.x - s * v.y, y: s * v.x + c * v.y, z: v.z }),
  };
}

/** The parts that stay with the robot, posed in the turret frame (none without a turret). */
export function fixedBody(mdl: LauncherModel, turretDeg: number): StaticBody | null {
  const t = mdl.turret;
  if (!t || !t.fixedParts.length) return null;
  const key = `fixed:${turretDeg.toFixed(2)}`;
  const tf = turretFrame(mdl, Number(turretDeg.toFixed(2)));
  return cached(mdl, key, () => body("robot-fixed", t.fixedParts.map((p) => ({ mesh: mapMesh(p.mesh, tf.toTurret), material: p.material }))));
}

/** The feed for an element in the turret frame (a fixed feed is turned against the turret). */
export function feedFor(mdl: LauncherModel, element: BallKind, turretDeg: number): { pos: V3; vel: V3 } {
  const f = mdl.feeds[element] ?? mdl.feed;
  if (!mdl.turret || mdl.turret.feedTurns || turretDeg === 0) return f;
  const tf = turretFrame(mdl, turretDeg);
  return { pos: tf.toTurret(f.pos), vel: tf.toTurretVec(f.vel) };
}

/**
 * Servo torque (N m, at the servo) from the ball's force on its parts at a contact point: about the
 * pivot through the ratio, or along the slide through mm per servo deg. `force` is on the ball (the
 * part feels the opposite).
 */
export function servoTorque(sv: ModelServo, force: V3, at: V3): number {
  const m = sv.motion;
  if (m.kind === "rotate") {
    const r = { x: at.x - m.pivot.x, y: at.y - m.pivot.y, z: at.z - m.pivot.z };
    const tq = -((r.y * force.z - r.z * force.y) * m.axis.x + (r.z * force.x - r.x * force.z) * m.axis.y + (r.x * force.y - r.y * force.x) * m.axis.z);
    return tq * m.ratio;
  }
  const along = -(force.x * m.dir.x + force.y * m.dir.y + force.z * m.dir.z);
  return along * (m.mPerServoDeg / DEG);
}

/** Time (s) for every servo to move from one element's setting to the other's (the slowest). */
export function switchTimeS(mdl: LauncherModel, from: BallKind, to: BallKind): number {
  let t = 0;
  for (const sv of mdl.servos) t = Math.max(t, servoTravelS(sv.spec, servoPosition(sv, from), servoPosition(sv, to)));
  return t;
}

/** The turret's servo position for an angle (deg from centre). */
export function turretServoPosition(mdl: LauncherModel, turretDeg: number): number {
  const t = mdl.turret!;
  return t.centerPosition + turretDeg / (t.spec.rangeDeg * t.ratio);
}

/** Seconds for the turret to turn between two angles (deg). */
export function turretTravelS(mdl: LauncherModel, fromDeg: number, toDeg: number): number {
  const t = mdl.turret!;
  return servoTravelS(t.spec, turretServoPosition(mdl, fromDeg), turretServoPosition(mdl, toDeg));
}
