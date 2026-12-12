/**
 * Faithful camera (R-V3): rendered frames through the AprilTag 3 detector (WebAssembly), and its
 * agreement with the fast model.
 */
import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { aprilTagDetector } from "../src/vision/apriltag.ts";
import { decodeGrayPng, encodeGrayPng } from "../src/vision/png.ts";
import { FaithfulCamera, renderCamera } from "../src/vision/faithful.ts";
import { renderFrame } from "../src/vision/render.ts";
import { staticMeshes, dynamicMeshes } from "../src/vision/scene.ts";
import { cameraCheck, summarizeCheck } from "../src/vision/check.ts";
import { initPhysics, PhysicsWorld } from "../src/physics/world.ts";
import { cellFrame, restTilt, type CellFrame } from "../src/field/hive.ts";
import { cameraPose, detectTags, type CamPose } from "../src/sensors/camera.ts";
import { loadRobotConfig, type CameraConfig } from "../src/robot/config.ts";
import { compileOpMode, runMatch } from "../src/sim/run.ts";
import { defaultScenario } from "../src/sim/scenario.ts";
import { Rng } from "../src/sim/rng.ts";
import type { CameraPort } from "../src/sdk/ports.ts";

const robot = loadRobotConfig(join(import.meta.dir, "../configs/robots/starter-bot.yaml"));
const cfg = robot.cameras![0]!;
const still = { vx: 0, vy: 0, yawRate: 0 };
const nominal = { lightingGain: 1, pixelNoise: 2, gauss: (() => { const r = new Rng(5); return () => r.gauss(); })() };

async function world(tilt = true) {
  await initPhysics();
  const physics = new PhysicsWorld(0.002);
  const body = physics.addRobot(-1, -1.5, 0, 0.45, 0.45, 0.3, 12, 0.5);
  physics.world.step();
  const cells: CellFrame[] = [
    cellFrame("red", "audience", tilt ? restTilt("audience") : 0),
    cellFrame("red", "far", tilt ? restTilt("audience") : 0),
    cellFrame("blue", "audience", tilt ? restTilt("far") : 0),
    cellFrame("blue", "far", tilt ? restTilt("far") : 0),
  ];
  return { physics, body, cells };
}

describe("faithful camera", () => {
  test("PNG frames round-trip", () => {
    const w = 37, h = 11;
    const px = new Uint8Array(w * h).map((_, i) => (i * 37 + (i >> 3)) & 255);
    const back = decodeGrayPng(encodeGrayPng(px, w, h));
    expect(back.width).toBe(w);
    expect(back.height).toBe(h);
    expect([...back.pixels]).toEqual([...px]);
  });

  test("the AprilTag detector finds a drawn tag36h11 tag and estimates its pose", () => {
    const d = aprilTagDetector();
    const tag = d.tagImage(36);
    expect(tag.size).toBe(10);
    const W = 300, H = 300, s = 16, o = 70;
    const img = new Uint8Array(W * H).fill(120);
    for (let y = 0; y < tag.size * s; y++) for (let x = 0; x < tag.size * s; x++) img[(o + y) * W + o + x] = tag.pixels[Math.floor(y / s) * tag.size + Math.floor(x / s)]!;
    const r = d.detect(img, W, H, { tagSize: 0.1, fx: 400, fy: 400, cx: 149.5, cy: 149.5 });
    expect(r.map((x) => x.id)).toEqual([36]);
    expect(r[0]!.hamming).toBe(0);
    // black square: 8 cells = 128 px of a 0.1 m tag at f = 400 -> 0.3125 m
    expect(r[0]!.t[2]).toBeCloseTo(0.3125, 3);
  });

  test("rendered tags decode with the true pose (range, bearing and orientation)", async () => {
    const { physics, body, cells } = await world();
    const cam = new FaithfulCamera({ physics, ownRobot: body, elements: () => [], cells: () => cells }, cfg);
    const tags = cells.flatMap((c) => c.tags);
    const quiet = { rangeNoise: 0, angleNoiseDeg: 0, dropout: 0, extraLatency: 0 };
    const port = { width: 640, height: 480 } as CameraPort;
    let compared = 0;
    for (const [x, y, hDeg] of [
      [-1.0, -1.47, 58],
      [-0.6, -1.4, 80],
      [-1.2, -1.1, 40],
    ] as const) {
      const yaw = (hDeg * Math.PI) / 180;
      const f = cam.capture(640, 480, x, y, yaw, still, nominal, 0);
      const truth = detectTags(cfg, port, cameraPose(cfg, x, y, yaw), tags, quiet, new Rng(1), 0, still, null, 2);
      expect(f.dets.length).toBeGreaterThan(0);
      for (const d of f.dets) {
        const t = truth.find((q) => q.id === d.id);
        if (!t) continue;
        compared++;
        expect(Math.abs(d.range - t.range) / t.range).toBeLessThan(0.01);
        expect(Math.abs(d.bearing - t.bearing)).toBeLessThan(0.5);
        expect(Math.abs(d.elevation - t.elevation)).toBeLessThan(0.5);
        expect(Math.abs(d.yaw - t.yaw)).toBeLessThan(3);
        expect(Math.abs(d.pitch - t.pitch)).toBeLessThan(3);
        expect(Math.abs(d.roll - t.roll)).toBeLessThan(3);
        for (let k = 0; k < 4; k++) expect(Math.hypot(d.corners[k]![0] - t.corners[k]![0], d.corners[k]![1] - t.corners[k]![1])).toBeLessThan(1.5);
      }
    }
    expect(compared).toBeGreaterThan(8);
  }, 60_000);

  test("lens distortion moves the detected corners as the Brown-Conrady model says", async () => {
    const { physics, body, cells } = await world();
    const dist: CameraConfig = { ...cfg, distortion: { k1: -0.25, k2: 0.05, p1: 0, p2: 0, k3: 0 } };
    const cam = new FaithfulCamera({ physics, ownRobot: body, elements: () => [], cells: () => cells }, dist);
    const [x, y, yaw] = [-1.0, -1.47, (58 * Math.PI) / 180];
    const f = cam.capture(640, 480, x, y, yaw, still, nominal, 0);
    const truth = detectTags(cfg, { width: 640, height: 480 } as CameraPort, cameraPose(cfg, x, y, yaw), cells.flatMap((c) => c.tags), { rangeNoise: 0, angleNoiseDeg: 0, dropout: 0, extraLatency: 0 }, new Rng(1), 0, still, null, 2);
    const distort = ([u, v]: [number, number]): [number, number] => {
      const xn = (u - cfg.cx) / cfg.fx, yn = (v - cfg.cy) / cfg.fy;
      const r2 = xn * xn + yn * yn;
      const k = 1 - 0.25 * r2 + 0.05 * r2 * r2;
      return [cfg.fx * xn * k + cfg.cx, cfg.fy * yn * k + cfg.cy];
    };
    let n = 0;
    for (const d of f.dets) {
      const t = truth.find((q) => q.id === d.id);
      if (!t) continue;
      n++;
      for (let k = 0; k < 4; k++) {
        const [u, v] = distort(t.corners[k]!);
        expect(Math.hypot(d.corners[k]![0] - u, d.corners[k]![1] - v)).toBeLessThan(1.5);
      }
    }
    expect(n).toBeGreaterThan(0);
  }, 60_000);

  test("motion blur from a fast spin defeats the decoder; lighting and noise reduce detections", async () => {
    const { physics, body, cells } = await world();
    const cam = new FaithfulCamera({ physics, ownRobot: body, elements: () => [], cells: () => cells }, cfg);
    const [x, y, yaw] = [-1.0, -1.47, (58 * Math.PI) / 180];
    const base = cam.capture(640, 480, x, y, yaw, still, nominal, 0).dets.length;
    expect(base).toBeGreaterThan(3);
    const spin = cam.capture(640, 480, x, y, yaw, { vx: 0, vy: 0, yawRate: 4 }, nominal, 0);
    expect(spin.subFrames).toBeGreaterThan(1);
    expect(spin.dets.length).toBe(0);
    const dark = cam.capture(640, 480, x, y, yaw, still, { lightingGain: 0.12, pixelNoise: 6, gauss: nominal.gauss }, 0).dets.length;
    expect(dark).toBeLessThan(base);
  }, 60_000);

  test("a HIVE that tips is rendered where it is now", async () => {
    const { physics, body, cells } = await world();
    let current = cells;
    const cam = new FaithfulCamera({ physics, ownRobot: body, elements: () => [], cells: () => current }, cfg);
    const [x, y, yaw] = [-1.0, -1.47, (58 * Math.PI) / 180];
    const before = cam.capture(640, 480, x, y, yaw, still, nominal, 0).dets.filter((d) => d.id >= 34 && d.id <= 37);
    expect(before.length).toBeGreaterThan(0);
    // red tips the other way: its audience cell drops and turns away
    current = [cellFrame("red", "audience", restTilt("far")), ...cells.slice(1)];
    const after = cam.capture(640, 480, x, y, yaw, still, nominal, 0).dets.filter((d) => d.id >= 34 && d.id <= 37);
    const moved = after.length === 0 || after.some((a) => Math.abs(a.range - (before.find((b) => b.id === a.id)?.range ?? 0)) > 3);
    expect(moved).toBe(true);
  }, 60_000);

  test("renders the scene: tile floor, walls and the HIVE (luminance in sensible ranges)", async () => {
    const { physics, body, cells } = await world();
    const meshes = [...staticMeshes(physics), ...dynamicMeshes(physics, body, [], cells)];
    // looking down at the floor from above the field centre
    // (right x down = forward, as for any real camera)
    const pose: CamPose = { pos: { x: 0.9, y: -0.9, z: 1.0 }, right: { x: 1, y: 0, z: 0 }, down: { x: 0, y: -1, z: 0 }, fwd: { x: 0, y: 0, z: -1 } };
    const img = renderFrame(meshes, pose, renderCamera(cfg, 160, 120));
    const mean = img.reduce((s, v) => s + v, 0) / img.length;
    expect(mean).toBeGreaterThan(60);
    expect(mean).toBeLessThan(140);
  });

  test("fast and faithful agree on how many tags a camera sees (camera-check)", async () => {
    const s = await cameraCheck(cfg, { samples: 60, seed: 11, width: 640, height: 480, lightingGain: 1, pixelNoise: 2, decimation: 2 });
    const sum = summarizeCheck(s, cfg, 2);
    expect(sum.faithfulDetections).toBeGreaterThan(50);
    const ratio = sum.fastDetections / sum.faithfulDetections;
    expect(ratio).toBeGreaterThan(0.8);
    expect(ratio).toBeLessThan(1.25);
    expect((sum.fastOnly + sum.faithfulOnly) / (sum.both + sum.fastOnly + sum.faithfulOnly)).toBeLessThan(0.25);
  }, 120_000);

  test(
    "a vision-driven auto runs on rendered frames: same lock-on and approach as in fast mode",
    async () => {
      const op = await compileOpMode("vision.VisionApproach", [join(import.meta.dir, "java")]);
      const start = { alliance: "red" as const, xIn: -60.6, yIn: -36, heading: 22.9 };
      const r = await runMatch(op, robot, defaultScenario(start, 1), { record: true, camera: "faithful" });
      expect(r.result.crashed).toBeNull();
      expect(r.result.camera?.mode).toBe("faithful");
      expect(r.result.camera!.rendered).toBeGreaterThan(10);
      const out = r.replay!.log.map((l) => l.msg);
      expect(out.some((l) => l.startsWith("locked"))).toBe(true);
      const range = Number(/^arrived range=([\d.]+)/.exec(out.find((l) => l.startsWith("arrived"))!)![1]);
      expect(range).toBeLessThanOrEqual(50);
      expect(range).toBeGreaterThan(40);
      // frames recorded for the viewer's camera panel
      const imgs = r.replay!.camera.filter((c) => c.image);
      expect(imgs.length).toBeGreaterThan(3);
      const png = decodeGrayPng(Buffer.from(imgs[0]!.image!, "base64"));
      expect(png.width).toBe(320);
      // the fast model, run on the same frames, sees tags in a similar number of them
      const c = r.result.camera!;
      expect(c.shadowFastWithTags).toBeGreaterThan(c.withTags * 0.6);
      expect(c.shadowFastWithTags).toBeLessThan(c.withTags * 1.6);
    },
    300_000,
  );

  test("faithful runs are deterministic", async () => {
    const op = await compileOpMode("vision.VisionApproach", [join(import.meta.dir, "java")]);
    const start = { alliance: "red" as const, xIn: -60.6, yIn: -36, heading: 22.9 };
    const scen = { ...defaultScenario(start, 3), camera: { rangeNoise: 0.01, angleNoiseDeg: 0.5, dropout: 0.05, extraLatencyS: 0, lightingGain: 0.8, pixelNoise: 3 } };
    const a = await runMatch(op, robot, scen, { record: false, camera: "faithful" });
    const b = await runMatch(op, robot, scen, { record: false, camera: "faithful" });
    const strip = (x: typeof a.result) => ({ ...x, camera: { ...x.camera!, renderMs: 0 } });
    expect(strip(b.result)).toEqual(strip(a.result));
  }, 300_000);
});
