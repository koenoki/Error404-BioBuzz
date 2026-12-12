/**
 * Fast-vs-faithful camera agreement (`bun sim camera-check`): many random camera poses facing the
 * HIVE, each run through the fast model (noise-free) and the faithful renderer + AprilTag detector.
 * Reports where they disagree, detection rates against tag size and view angle (to check the fast
 * model's minTagPx and decode curve), and the detector's pose accuracy against the true pose.
 */
import { cellBox, cellFrame, restTilt, type CellFrame } from "../field/hive.ts";
import { APRILTAG, m, type Alliance, type CellSide } from "../field/spec.ts";
import { initPhysics, PhysicsWorld, quatZ } from "../physics/world.ts";
import type { CameraConfig } from "../robot/config.ts";
import type { CameraPort } from "../sdk/ports.ts";
import { blurPx, cameraPose, detectTags, type CamPose } from "../sensors/camera.ts";
import { dot, sub, type V3 } from "../field/geometry.ts";
import { lineBlocker } from "../sim/simulation.ts";
import { Rng } from "../sim/rng.ts";
import { FaithfulCamera } from "./faithful.ts";

export interface TagSample {
  id: number;
  /** Longest and shortest projected side (px), and angle between the tag normal and the line to the camera (deg). */
  px: number;
  minPx: number;
  angleDeg: number;
  rangeIn: number;
  inImage: boolean;
  /** Distance (px) from the nearest projected corner to the image border (negative: outside). */
  edgePx: number;
  /** Projected corners (px). */
  uv: [number, number][];
  occluded: boolean;
  fast: boolean;
  faithful: boolean;
  /** Fast model's smear during the exposure relative to the tag's size (0 when still). */
  blur: number;
  /** Faithful detection vs truth: range error (fraction) and bearing error (deg). */
  rangeErr?: number;
  bearingErrDeg?: number;
}

export interface CheckOptions {
  samples: number;
  seed: number;
  width: number;
  height: number;
  lightingGain: number;
  pixelNoise: number;
  /** AprilTag decimation (the FTC SDK's default is 2). */
  decimation: number;
  /** Fraction of poses taken while the robot turns and drives (motion blur). Default 0. */
  moving?: number;
}

/** Runs the sweep. */
export async function cameraCheck(
  cfg: CameraConfig,
  o: CheckOptions,
  progress?: (i: number) => void,
  onFrame?: (image: Uint8Array, samples: TagSample[]) => void,
): Promise<TagSample[]> {
  await initPhysics();
  const physics = new PhysicsWorld(0.002);
  const body = physics.addRobot(0, -1.5, 0, 0.4, 0.4, 0.3, 12, 0.5);
  // the HIVEs at rest as a match starts: red's audience CELL and blue's far CELL raised
  const up: Record<Alliance, CellSide> = { red: "audience", blue: "far" };
  const cells: CellFrame[] = (["red", "blue"] as Alliance[]).flatMap((a) => (["audience", "far"] as CellSide[]).map((sd) => cellFrame(a, sd, restTilt(up[a]))));
  const tags = cells.flatMap((c) => c.tags);
  const blocked = lineBlocker(physics, body, cells.map(cellBox));
  const cam = new FaithfulCamera({ physics, ownRobot: body, elements: () => [], cells: () => cells }, cfg);
  const rng = new Rng(o.seed);
  const pixRng = rng.fork("pixels");
  const port = { width: o.width, height: o.height } as CameraPort;
  const quiet = { rangeNoise: 0, angleNoiseDeg: 0, dropout: 0, extraLatency: 0 };
  const out: TagSample[] = [];
  const sx = o.width / cfg.width;
  const fx = cfg.fx * sx;
  const fy = cfg.fy * (o.height / cfg.height);
  const cx = cfg.cx * sx;
  const cy = cfg.cy * (o.height / cfg.height);
  for (let i = 0; i < o.samples; i++) {
    progress?.(i);
    // a pose on the field, roughly facing one of the cells (the robot drives below the HIVE arms too)
    const target = tags[Math.floor(rng.next() * tags.length)]!;
    let x = 0, y = 0;
    for (let k = 0; k < 20; k++) {
      x = rng.uniform(-1.7, 1.7);
      y = rng.uniform(-1.7, 1.7);
      if (Math.hypot(x - target.center.x, y - target.center.y) > 0.3) break;
    }
    const yaw = Math.atan2(target.center.y - y, target.center.x - x) + rng.uniform(-0.6, 0.6);
    body.setTranslation({ x, y, z: 0.16 }, true);
    body.setRotation(quatZ(yaw), true);
    // ray casts see colliders only after a step has updated the scene queries
    physics.world.step();
    const cp = cameraPose(cfg, x, y, yaw);
    const moving = rng.next() < (o.moving ?? 0);
    const motion = moving ? { vx: rng.uniform(-1.2, 1.2), vy: rng.uniform(-1.2, 1.2), yawRate: rng.uniform(-3, 3) } : { vx: 0, vy: 0, yawRate: 0 };
    const fast = new Set(detectTags(cfg, port, cp, tags, quiet, rng.fork(`f${i}`), 0, motion, blocked, o.decimation).map((d) => d.id));
    const frame = cam.capture(o.width, o.height, x, y, yaw, motion, { lightingGain: o.lightingGain, pixelNoise: o.pixelNoise, gauss: () => pixRng.gauss() }, 0, o.decimation);
    const faithful = new Map(frame.dets.map((d) => [d.id, d]));
    const first = out.length;
    for (const tag of tags) {
      const g = geometry(cp, tag, fx, fy, cx, cy, o.width, o.height);
      if (!g) continue;
      const s: TagSample = {
        id: tag.id,
        px: g.px,
        minPx: g.minPx,
        angleDeg: g.angleDeg,
        rangeIn: g.rangeIn,
        inImage: g.inImage,
        edgePx: g.edgePx,
        uv: g.uv,
        occluded: [tag.center, ...g.corners].some((p) => blocked(cp.pos, p, tag)),
        fast: fast.has(tag.id),
        faithful: faithful.has(tag.id),
        blur: moving ? blurPx(cfg, fx, g.pc, motion, cp) / g.px : 0,
      };
      const d = faithful.get(tag.id);
      if (d) {
        const truthRange = Math.hypot(g.pc.x, g.pc.z) / 0.0254;
        s.rangeErr = (d.range - truthRange) / truthRange;
        s.bearingErrDeg = d.bearing - (Math.atan2(-g.pc.x, g.pc.z) * 180) / Math.PI;
      }
      out.push(s);
    }
    onFrame?.(frame.image, out.slice(first));
  }
  return out;
}

/** Projection of a tag facing the camera and in front of it; null otherwise. */
function geometry(cp: CamPose, tag: { center: V3; normal: V3; right: V3; up: V3 }, fx: number, fy: number, cx: number, cy: number, w: number, h: number) {
  const to = (p: V3) => {
    const d = sub(p, cp.pos);
    return { x: dot(d, cp.right), y: dot(d, cp.down), z: dot(d, cp.fwd) };
  };
  const pc = to(tag.center);
  if (pc.z < 0.1) return null;
  const toCam = sub(cp.pos, tag.center);
  const dist = Math.hypot(toCam.x, toCam.y, toCam.z);
  const cos = dot(tag.normal, toCam) / dist;
  if (cos <= 0.05) return null;
  const half = m(APRILTAG.sizeIn) / 2;
  const corners: V3[] = [];
  const uv: [number, number][] = [];
  for (const [a, b] of [[-1, -1], [1, -1], [1, 1], [-1, 1]] as const) {
    const wc = {
      x: tag.center.x + (a * tag.right.x + b * tag.up.x) * half,
      y: tag.center.y + (a * tag.right.y + b * tag.up.y) * half,
      z: tag.center.z + (a * tag.right.z + b * tag.up.z) * half,
    };
    corners.push(wc);
    const q = to(wc);
    if (q.z < 0.05) return null;
    uv.push([cx + (fx * q.x) / q.z, cy + (fy * q.y) / q.z]);
  }
  const u = cx + (fx * pc.x) / pc.z;
  const v = cy + (fy * pc.y) / pc.z;
  // well outside the picture: not a candidate
  if (u < -w * 0.25 || u > w * 1.25 || v < -h * 0.25 || v > h * 1.25) return null;
  const sides = uv.map((p, i) => Math.hypot(p[0] - uv[(i + 1) % 4]![0], p[1] - uv[(i + 1) % 4]![1]));
  const px = Math.max(...sides);
  const minPx = Math.min(...sides);
  const inImage = uv.every(([a, b]) => a >= 0 && b >= 0 && a < w && b < h);
  const edgePx = Math.min(...uv.map(([a, b]) => Math.min(a, b, w - 1 - a, h - 1 - b)));
  return { pc, px, minPx, angleDeg: (Math.acos(Math.min(1, cos)) * 180) / Math.PI, rangeIn: dist / 0.0254, inImage, edgePx, corners, uv };
}

export interface CheckSummary {
  candidates: number;
  both: number;
  fastOnly: number;
  faithfulOnly: number;
  neither: number;
  /** Detections per mode: their ratio shows whether fast mode is optimistic (> 1) or pessimistic. */
  fastDetections: number;
  faithfulDetections: number;
  /**
   * Detection rates of unoccluded tags fully in the picture, by shortest side relative to
   * minTagPx x decimation (r; fast mode decodes half at r = 0.92 when facing the camera) and by
   * view angle.
   */
  byR: { lo: number; hi: number; n: number; rate: number; fastRate: number }[];
  byAngle: { lo: number; hi: number; n: number; rate: number; fastRate: number }[];
  /** Faithful pose error vs truth by range (in): median |range error| (%) and |bearing error| (deg). */
  byRange: { lo: number; hi: number; n: number; medRangeErrPct: number; medBearingErrDeg: number }[];
}

const median = (a: number[]) => (a.length ? [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)]! : NaN);

export function summarizeCheck(s: TagSample[], cfg: CameraConfig, decimation: number): CheckSummary {
  const fair = s.filter((t) => t.edgePx >= 8 && !t.occluded);
  const bins = <T>(edges: number[], key: (t: TagSample) => number, pick: TagSample[], f: (g: TagSample[], lo: number, hi: number) => T) =>
    edges.slice(0, -1).map((lo, i) => f(pick.filter((t) => key(t) >= lo && key(t) < edges[i + 1]!), lo, edges[i + 1]!)).filter((b) => (b as { n: number }).n > 0);
  const rate = (g: TagSample[], lo: number, hi: number) => ({
    lo,
    hi,
    n: g.length,
    rate: g.filter((t) => t.faithful).length / Math.max(1, g.length),
    fastRate: g.filter((t) => t.fast).length / Math.max(1, g.length),
  });
  const unit = cfg.minTagPx * Math.max(1, decimation);
  const byR = bins([0, 0.6, 0.8, 0.9, 1, 1.1, 1.2, 1.4, 1.7, 2, 3, 100], (t) => t.minPx / unit, fair.filter((t) => t.angleDeg < 50), rate);
  const byAngle = bins([0, 40, 50, 55, 60, 65, 70, 75, 90], (t) => t.angleDeg, fair.filter((t) => t.px >= 2.5 * unit), rate);
  const det = s.filter((t) => t.faithful && t.rangeErr !== undefined);
  const byRange = bins([0, 24, 48, 72, 96, 120, 200], (t) => t.rangeIn, det, (g, lo, hi) => ({
    lo,
    hi,
    n: g.length,
    medRangeErrPct: median(g.map((t) => Math.abs(t.rangeErr!) * 100)),
    medBearingErrDeg: median(g.map((t) => Math.abs(t.bearingErrDeg!))),
  }));
  return {
    candidates: s.length,
    both: s.filter((t) => t.fast && t.faithful).length,
    fastOnly: s.filter((t) => t.fast && !t.faithful).length,
    faithfulOnly: s.filter((t) => !t.fast && t.faithful).length,
    neither: s.filter((t) => !t.fast && !t.faithful).length,
    fastDetections: s.filter((t) => t.fast).length,
    faithfulDetections: s.filter((t) => t.faithful).length,
    byR,
    byAngle,
    byRange,
  };
}
