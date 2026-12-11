/**
 * Simulated webcam, fast mode (R-V3): AprilTag detections computed from geometry, with range,
 * view-angle, image-bounds and pixel-size limits, occlusion, motion blur, pose noise growing with
 * distance, dropouts and latency. Detections are reported in the FTC SDK's conventions (AprilTagPoseFtc: x right,
 * y forward, z up from the camera, inches; bearing/elevation/yaw/pitch/roll in degrees).
 */
import type { CameraConfig } from "../robot/config.ts";
import type { CameraDetection, CameraPort } from "../sdk/ports.ts";
import { dot, sub, type V3 } from "../field/geometry.ts";
import type { TagPose } from "../field/hive.ts";
import { APRILTAG, m } from "../field/spec.ts";
import type { Rng } from "../sim/rng.ts";

export interface CameraNoise {
  /** Fractional range noise (1 sigma) at 1 m, growing with range squared. */
  rangeNoise: number;
  /** Angle noise (deg, 1 sigma). */
  angleNoiseDeg: number;
  /** Probability a visible tag is missed in a frame. */
  dropout: number;
  /** Extra latency (s). */
  extraLatency: number;
}

/** Camera motion during the exposure (world frame, m/s and rad/s). */
export interface CamMotion {
  vx: number;
  vy: number;
  yawRate: number;
}

/** True if something blocks the straight line between two points (the field supplies this). */
export type LineBlocked = (from: V3, to: V3, tag: TagPose) => boolean;

export interface CamPose {
  pos: V3;
  /** Camera axes in the world: right, down, forward (OpenCV convention). */
  right: V3;
  down: V3;
  fwd: V3;
}

/** World pose of a camera mounted on a robot at (x, y, yaw). */
export function cameraPose(c: CameraConfig, rx: number, ry: number, ryaw: number, rz = 0): CamPose {
  const yaw = ryaw + (c.yawDeg * Math.PI) / 180;
  const pitch = (c.pitchDeg * Math.PI) / 180;
  const roll = (c.rollDeg * Math.PI) / 180;
  const cy = Math.cos(ryaw);
  const sy = Math.sin(ryaw);
  const pos = { x: rx + m(c.xIn) * cy - m(c.yIn) * sy, y: ry + m(c.xIn) * sy + m(c.yIn) * cy, z: rz + m(c.zIn) };
  // forward: heading yaw, pitched up
  const fwd = { x: Math.cos(yaw) * Math.cos(pitch), y: Math.sin(yaw) * Math.cos(pitch), z: Math.sin(pitch) };
  // right (before roll): horizontal, to the right of forward
  let right = { x: Math.sin(yaw), y: -Math.cos(yaw), z: 0 };
  // down = fwd x right... OpenCV: x right, y down, z forward => down = z cross x = fwd x right
  let down = { x: fwd.y * right.z - fwd.z * right.y, y: fwd.z * right.x - fwd.x * right.z, z: fwd.x * right.y - fwd.y * right.x };
  if (roll !== 0) {
    const c = Math.cos(roll);
    const s = Math.sin(roll);
    const r2 = { x: right.x * c + down.x * s, y: right.y * c + down.y * s, z: right.z * c + down.z * s };
    const d2 = { x: down.x * c - right.x * s, y: down.y * c - right.y * s, z: down.z * c - right.z * s };
    right = r2;
    down = d2;
  }
  return { pos, right, down, fwd };
}

function toCam(cp: CamPose, p: V3): V3 {
  const d = sub(p, cp.pos);
  return { x: dot(d, cp.right), y: dot(d, cp.down), z: dot(d, cp.fwd) };
}

/** Computes the detections a frame taken now would produce. */
export function detectTags(
  c: CameraConfig,
  port: CameraPort,
  cp: CamPose,
  tags: TagPose[],
  noise: CameraNoise,
  rng: Rng,
  t: number,
  motion: CamMotion = { vx: 0, vy: 0, yawRate: 0 },
  blocked: LineBlocked | null = null,
): CameraDetection[] {
  const sx = port.width / c.width;
  const sy = port.height / c.height;
  const fx = c.fx * sx;
  const fy = c.fy * sy;
  const cx = c.cx * sx;
  const cyy = c.cy * sy;
  const half = m(APRILTAG.sizeIn) / 2;
  const out: CameraDetection[] = [];
  const maxRange = m(c.maxRangeIn);
  const cosView = Math.cos((c.maxViewAngleDeg * Math.PI) / 180);
  for (const tag of tags) {
    const pc = toCam(cp, tag.center);
    if (pc.z <= 0.05) continue;
    const dist = Math.hypot(pc.x, pc.y, pc.z);
    if (dist > maxRange) continue;
    // the tag face must point at the camera
    const toCamDir = sub(cp.pos, tag.center);
    const facing = dot(tag.normal, toCamDir) / dist;
    if (facing < cosView) continue;
    // project the corners
    const corners: [number, number][] = [];
    const worldCorners: V3[] = [];
    let inside = true;
    for (const [a, b] of [
      [-1, -1],
      [1, -1],
      [1, 1],
      [-1, 1],
    ] as const) {
      const wc = {
        x: tag.center.x + (a * tag.right.x + b * tag.up.x) * half,
        y: tag.center.y + (a * tag.right.y + b * tag.up.y) * half,
        z: tag.center.z + (a * tag.right.z + b * tag.up.z) * half,
      };
      worldCorners.push(wc);
      const q = toCam(cp, wc);
      if (q.z <= 0.01) {
        inside = false;
        break;
      }
      const u = cx + (fx * q.x) / q.z;
      const v = cyy + (fy * q.y) / q.z;
      if (u < 0 || v < 0 || u >= port.width || v >= port.height) inside = false;
      corners.push([u, v]);
    }
    if (!inside) continue;
    const side = Math.max(...corners.map((p, i) => Math.hypot(p[0] - corners[(i + 1) % 4]![0], p[1] - corners[(i + 1) % 4]![1])));
    if (side < c.minTagPx) continue;
    // occlusion: the decoder needs the whole tag, so every corner (and the centre) must be in view
    if (blocked && [tag.center, ...worldCorners].some((p) => blocked(cp.pos, p, tag))) continue;
    // motion blur: pixels the tag smears across during the exposure, relative to its size
    const blur = blurPx(c, fx, pc, motion, cp) / side;
    if (blur > 0.5 || rng.next() < Math.max(noise.dropout, (blur - 0.15) / 0.35)) continue;
    // pose noise: grows with range^2, with obliquity and with blur
    const sigma = noise.rangeNoise * dist * dist * (1 + (1 - facing) * 2) * (1 + 4 * blur);
    const nx = pc.x * (1 + rng.gauss() * sigma);
    const ny = pc.y * (1 + rng.gauss() * sigma);
    const nz = pc.z * (1 + rng.gauss() * sigma);
    // FTC pose: x right, y forward, z up (inches)
    const X = nx / 0.0254;
    const Y = nz / 0.0254;
    const Z = -ny / 0.0254;
    // tag orientation relative to the camera, from its normal in the FTC frame
    const nrm = toCamDirVec(cp, tag.normal);
    const ftcN = { x: nrm.x, y: nrm.z, z: -nrm.y };
    const up = toCamDirVec(cp, tag.up);
    const ftcUp = { x: up.x, y: up.z, z: -up.y };
    const an = noise.angleNoiseDeg;
    const yaw = (Math.atan2(ftcN.x, -ftcN.y) * 180) / Math.PI + rng.gauss() * an;
    const pitch = (Math.atan2(ftcN.z, -ftcN.y) * 180) / Math.PI + rng.gauss() * an;
    const roll = (Math.atan2(ftcUp.x, ftcUp.z) * 180) / Math.PI + rng.gauss() * an;
    const ccx = corners.reduce((s, p) => s + p[0], 0) / 4;
    const ccy = corners.reduce((s, p) => s + p[1], 0) / 4;
    out.push({
      id: tag.id,
      x: X,
      y: Y,
      z: Z,
      yaw,
      pitch,
      roll,
      range: Math.hypot(X, Y),
      bearing: (Math.atan2(-X, Y) * 180) / Math.PI,
      elevation: (Math.atan2(Z, Y) * 180) / Math.PI,
      cx: ccx,
      cy: ccy,
      corners,
      decisionMargin: Math.max(5, Math.min(200, side * 2 * facing)),
      hamming: 0,
      captureTime: t,
    });
  }
  return out;
}

/**
 * Smear (px) of a point at camera coordinates pc during the exposure: turning sweeps the image by
 * fx * yawRate * T; driving moves a point at depth z by fx * v_lateral / z * T.
 */
export function blurPx(c: CameraConfig, fx: number, pc: V3, motion: CamMotion, cp: CamPose): number {
  const T = (c.exposureMs ?? 10) / 1000;
  const vLat = motion.vx * cp.right.x + motion.vy * cp.right.y; // velocity across the image
  const vFwd = motion.vx * cp.fwd.x + motion.vy * cp.fwd.y;
  const turn = fx * Math.abs(motion.yawRate);
  const slide = (fx * Math.abs(vLat)) / Math.max(pc.z, 0.05);
  const zoom = (fx * Math.abs(vFwd) * Math.hypot(pc.x, pc.y)) / Math.max(pc.z * pc.z, 0.0025);
  return (turn + slide + zoom) * T;
}

function toCamDirVec(cp: CamPose, d: V3): V3 {
  return { x: dot(d, cp.right), y: dot(d, cp.down), z: dot(d, cp.fwd) };
}
