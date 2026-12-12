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
  decimation = 2,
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
    const sides = corners.map((p, i) => Math.hypot(p[0] - corners[(i + 1) % 4]![0], p[1] - corners[(i + 1) % 4]![1]));
    const side = Math.max(...sides);
    // Decoding depends on the shortest side (foreshortening) relative to the decimation, and gets
    // harder with obliquity. Fitted against the faithful camera (`bun sim camera-check`, Dec 2026):
    // p = 0.5 at r = r50 (0.85 facing the camera, 1.3 at 67 deg, 2.3 at 77 deg), linear over +-0.2.
    const r = Math.min(...sides) / (c.minTagPx * Math.max(1, decimation));
    const viewDeg = (Math.acos(Math.min(1, facing)) * 180) / Math.PI;
    const r50 = 0.85 + 0.007 * Math.max(0, viewDeg - 30) + 0.02 * Math.max(0, viewDeg - 55) + 0.08 * Math.max(0, viewDeg - 68);
    const pDecode = Math.min(1, Math.max(0, 0.5 + (r - r50) / 0.4));
    if (pDecode <= 0) continue;
    // occlusion: the decoder needs the whole tag and its white border, so a 6 x 6 grid over them
    // (0.8 in apart: thinner than a HIVE leg) must be in view
    if (blocked && tagGrid(tag, half * 1.25).some((p) => blocked(cp.pos, p, tag))) continue;
    if (pDecode < 1 && rng.next() > pDecode) continue;
    // motion blur: pixels the tag smears across during the exposure, relative to its size
    const blur = blurPx(c, fx, pc, motion, cp) / side;
    if (blur > 0.5 || rng.next() < Math.max(noise.dropout, (blur - 0.15) / 0.35)) continue;
    // pose noise: grows with range^2, with obliquity and with blur
    const sigma = noise.rangeNoise * dist * dist * (1 + (1 - facing) * 2) * (1 + 4 * blur);
    const noisy = { x: pc.x * (1 + rng.gauss() * sigma), y: pc.y * (1 + rng.gauss() * sigma), z: pc.z * (1 + rng.gauss() * sigma) };
    const an = noise.angleNoiseDeg;
    const ccx = corners.reduce((s, p) => s + p[0], 0) / 4;
    const ccy = corners.reduce((s, p) => s + p[1], 0) / 4;
    out.push(
      ftcDetection(tag.id, noisy, toCamDirVec(cp, tag.normal), toCamDirVec(cp, tag.up), [ccx, ccy], corners, Math.max(5, Math.min(200, side * 2 * facing)), 0, t, [
        rng.gauss() * an,
        rng.gauss() * an,
        rng.gauss() * an,
      ]),
    );
  }
  return out;
}

/** Sample points over a square of half-size `half` on a tag: a 6 x 6 grid including the corners. */
function tagGrid(tag: TagPose, half: number): V3[] {
  const out: V3[] = [];
  for (let i = 0; i < 6; i++)
    for (let j = 0; j < 6; j++) {
      const a = (-1 + (2 * i) / 5) * half;
      const b = (-1 + (2 * j) / 5) * half;
      out.push({
        x: tag.center.x + a * tag.right.x + b * tag.up.x,
        y: tag.center.y + a * tag.right.y + b * tag.up.y,
        z: tag.center.z + a * tag.right.z + b * tag.up.z,
      });
    }
  return out;
}

/**
 * A detection in the FTC SDK's conventions from a tag pose in the camera frame (OpenCV axes, metres):
 * centre position, outward normal and image-up direction of the tag.
 */
export function ftcDetection(
  id: number,
  pc: V3,
  normalCam: V3,
  upCam: V3,
  center: [number, number],
  corners: [number, number][],
  decisionMargin: number,
  hamming: number,
  t: number,
  angleNoiseDeg: [number, number, number] = [0, 0, 0],
): CameraDetection {
  // FTC pose: x right, y forward, z up (inches)
  const X = pc.x / 0.0254;
  const Y = pc.z / 0.0254;
  const Z = -pc.y / 0.0254;
  // tag orientation relative to the camera, from its normal and up in the FTC frame
  const ftcN = { x: normalCam.x, y: normalCam.z, z: -normalCam.y };
  const ftcUp = { x: upCam.x, y: upCam.z, z: -upCam.y };
  return {
    id,
    x: X,
    y: Y,
    z: Z,
    yaw: (Math.atan2(ftcN.x, -ftcN.y) * 180) / Math.PI + angleNoiseDeg[0],
    pitch: (Math.atan2(ftcN.z, -ftcN.y) * 180) / Math.PI + angleNoiseDeg[1],
    roll: (Math.atan2(ftcUp.x, ftcUp.z) * 180) / Math.PI + angleNoiseDeg[2],
    range: Math.hypot(X, Y),
    bearing: (Math.atan2(-X, Y) * 180) / Math.PI,
    elevation: (Math.atan2(Z, Y) * 180) / Math.PI,
    cx: center[0],
    cy: center[1],
    corners,
    decisionMargin,
    hamming,
    captureTime: t,
  };
}

/**
 * Could any tag appear in a frame (faithful mode renders only then)? Generous: a tag whose face
 * points at the camera and whose centre projects within a tag's width of the image.
 */
export function anyTagInView(c: CameraConfig, width: number, height: number, cp: CamPose, tags: TagPose[]): boolean {
  const fx = (c.fx * width) / c.width;
  const fy = (c.fy * height) / c.height;
  const cx = (c.cx * width) / c.width;
  const cy = (c.cy * height) / c.height;
  const size = m(APRILTAG.sizeIn);
  for (const tag of tags) {
    const pc = toCam(cp, tag.center);
    if (pc.z <= 0.05) continue;
    if (dot(tag.normal, sub(cp.pos, tag.center)) <= 0) continue;
    const margin = (fx * size) / pc.z;
    const u = cx + (fx * pc.x) / pc.z;
    const v = cy + (fy * pc.y) / pc.z;
    if (u > -margin && u < width + margin && v > -margin && v < height + margin) return true;
  }
  return false;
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
