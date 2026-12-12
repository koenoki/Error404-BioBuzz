/**
 * Faithful camera mode (R-V3): renders each frame of the scene and runs the real AprilTag detector
 * on it, then reports detections in the FTC SDK's conventions, as fast mode does.
 *
 * Differences from fast mode come out of the image itself, not from rules: tag size in pixels,
 * obliquity, partial occlusion, motion blur, lighting, sensor noise and lens distortion decide
 * whether a tag decodes and how accurate its pose is.
 */
import type RAPIER from "@dimforge/rapier3d-compat";
import type { CellFrame } from "../field/hive.ts";
import type { ElementKind } from "../field/spec.ts";
import { APRILTAG, m } from "../field/spec.ts";
import type { PhysicsWorld } from "../physics/world.ts";
import type { CameraConfig } from "../robot/config.ts";
import type { CameraDetection } from "../sdk/ports.ts";
import { blurPx, cameraPose, ftcDetection, type CamMotion, type CamPose } from "../sensors/camera.ts";
import { aprilTagDetector } from "./apriltag.ts";
import { exposeFrames, renderFrame, type Mesh, type RenderCamera } from "./render.ts";
import { dynamicMeshes, staticMeshes } from "./scene.ts";

export interface FaithfulSource {
  physics: PhysicsWorld;
  ownRobot: RAPIER.RigidBody;
  elements: () => Iterable<{ kind: ElementKind; body: RAPIER.RigidBody | null }>;
  cells: () => CellFrame[];
}

export interface FaithfulSensor {
  /** Brightness multiplier (lighting and exposure), 1 = nominal. */
  lightingGain: number;
  /** Read noise in luminance units (1 sigma). */
  pixelNoise: number;
  gauss: () => number;
}

export interface FaithfulFrame {
  dets: CameraDetection[];
  image: Uint8Array;
  width: number;
  height: number;
  /** Sub-frames rendered for motion blur. */
  subFrames: number;
}

/** Intrinsics scaled to the resolution the robot code chose. */
export function renderCamera(c: CameraConfig, width: number, height: number): RenderCamera {
  const sx = width / c.width;
  const sy = height / c.height;
  return { width, height, fx: c.fx * sx, fy: c.fy * sy, cx: c.cx * sx, cy: c.cy * sy, distortion: c.distortion };
}

export class FaithfulCamera {
  private staticScene: Mesh[] | null = null;

  constructor(
    private readonly src: FaithfulSource,
    private readonly cfg: CameraConfig,
  ) {}

  /**
   * Renders the exposure ending at the robot pose (x, y, yaw) and detects tags. The exposure is
   * averaged over sub-frames along the robot's motion, so blur matches fast mode's model.
   */
  capture(width: number, height: number, x: number, y: number, yaw: number, motion: CamMotion, sensor: FaithfulSensor, t: number, decimation = 2): FaithfulFrame {
    const cam = renderCamera(this.cfg, width, height);
    this.staticScene ??= staticMeshes(this.src.physics);
    const scene = [...this.staticScene, ...dynamicMeshes(this.src.physics, this.src.ownRobot, this.src.elements(), this.src.cells())];
    const cp = cameraPose(this.cfg, x, y, yaw);
    // smear across the frame centre at 1.5 m decides how many sub-frames the exposure needs
    const smear = blurPx(this.cfg, cam.fx, { x: 0.3, y: 0.3, z: 1.5 }, motion, cp);
    const n = Math.max(1, Math.min(8, Math.ceil(smear / 1.5)));
    const T = (this.cfg.exposureMs ?? 10) / 1000;
    const frames: Float32Array[] = [];
    for (let i = 0; i < n; i++) {
      // sub-frame times spread over the exposure, ending now
      const s = n === 1 ? 0 : (T * (n - 1 - i)) / (n - 1);
      const pose: CamPose = s === 0 ? cp : cameraPose(this.cfg, x - motion.vx * s, y - motion.vy * s, yaw - motion.yawRate * s);
      frames.push(renderFrame(scene, pose, cam));
    }
    const image = exposeFrames(frames, { gain: sensor.lightingGain, noise: sensor.pixelNoise, gauss: sensor.gauss });
    return { dets: this.detect(image, cam, t, decimation), image, width, height, subFrames: n };
  }

  /** Runs the detector on an image and converts its results. */
  detect(image: Uint8Array, cam: RenderCamera, t: number, decimation = 2): CameraDetection[] {
    const raw = aprilTagDetector().detect(image, cam.width, cam.height, { decimation, tagSize: m(APRILTAG.sizeIn), fx: cam.fx, fy: cam.fy, cx: cam.cx, cy: cam.cy });
    return raw.map((d) => {
      // tag frame (AprilTag): x right, y down, z into the tag; R's columns are those axes in the camera frame
      const R = d.R;
      const normal = { x: -R[2]!, y: -R[5]!, z: -R[8]! };
      const up = { x: -R[1]!, y: -R[4]!, z: -R[7]! };
      const pc = { x: d.t[0], y: d.t[1], z: d.t[2] };
      return ftcDetection(d.id, pc, normal, up, d.center, d.corners, d.decisionMargin, d.hamming, t);
    });
  }
}
