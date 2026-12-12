/** The viewer's camera view (viewer/camera-view.ts) agrees with the simulator's camera model. */
import { afterEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { buildCameraFrame, decodable, type CameraScene } from "../viewer/camera-view.ts";
import { loadRobotConfig } from "../src/robot/config.ts";
import { cameraPose, detectTags } from "../src/sensors/camera.ts";
import { cellFrame, restTilt } from "../src/field/hive.ts";
import { Rng } from "../src/sim/rng.ts";
import { Simulation } from "../src/sim/simulation.ts";
import { defaultScenario } from "../src/sim/scenario.ts";
import { resolveStart } from "../src/sim/starts.ts";
import { aprilTagDetector } from "../src/vision/apriltag.ts";
import { TAGS } from "../src/field/tags.ts";

const robot = loadRobotConfig(join(import.meta.dir, "../configs/robots/starter-bot-vision.yaml"));
const cam = robot.cameras![0]!;
const quiet = { rangeNoise: 0, angleNoiseDeg: 0, dropout: 0, extraLatency: 0 };
const IN = 0.0254;
let sim: Simulation | null = null;
afterEach(() => {
  sim?.free();
  sim = null;
});

function scene(x: number, y: number, yawDeg: number, tilt: { red: number; blue: number }, width = cam.width, height = cam.height): CameraScene {
  return { mount: cam, width, height, robot: { x: x * IN, y: y * IN, yaw: (yawDeg * Math.PI) / 180 }, tilt, balls: [], tagImages: null };
}

describe("viewer camera view", () => {
  for (const [label, w, h] of [["640x480", 640, 480], ["320x240", 320, 240]] as const)
    test(`tag corners land where the simulator's camera puts them (${label})`, () => {
      const tilt = { red: restTilt("audience"), blue: restTilt("far") };
      const f = buildCameraFrame(scene(-12.75, -63.25, 90, tilt, w, h));
      const frames = (["red", "blue"] as const).flatMap((a) => (["audience", "far"] as const).map((sd) => cellFrame(a, sd, tilt[a])));
      const dets = detectTags(cam, { width: w, height: h } as any, cameraPose(cam, -12.75 * IN, -63.25 * IN, Math.PI / 2), frames.flatMap((fr) => fr.tags), quiet, new Rng(1), 0, undefined, null, 1);
      expect(dets.length).toBe(8);
      for (const d of dets) {
        const v = f.tagsInView.find((t) => t.id === d.id);
        expect(v).toBeDefined();
        expect(decodable(v!)).toBe(true);
        for (let k = 0; k < 4; k++) {
          expect(Math.abs(v!.corners[k]![0] - d.corners[k]![0])).toBeLessThan(0.01);
          expect(Math.abs(v!.corners[k]![1] - d.corners[k]![1])).toBeLessThan(0.01);
        }
      }
      // the picture has the tags' black cells and the HIVE
      expect(f.cmds.length).toBeGreaterThan(100);
    });

  test("a tipped HIVE shows no readable tags from behind it", () => {
    const f = buildCameraFrame(scene(-12.75, -63.25, 90, { red: restTilt("far"), blue: restTilt("far") }));
    expect(f.tagsInView.filter(decodable)).toEqual([]);
  });

  test("tag images from the AprilTag library: 10 x 10 with a white border and a black ring", () => {
    const img = aprilTagDetector().tagImage(TAGS[0]!.id);
    expect(img.size).toBe(10);
    const at = (r: number, c: number) => img.pixels[r * 10 + c]! > 127;
    for (let i = 0; i < 10; i++) expect(at(0, i) && at(9, i) && at(i, 0) && at(i, 9)).toBe(true);
    for (let i = 1; i < 9; i++) expect(at(1, i) || at(8, i) || at(i, 1) || at(i, 8)).toBe(false);
  });

  test("replays record the camera mount", async () => {
    sim = await Simulation.create(robot, defaultScenario(resolveStart("red-hive"), 1), { record: true });
    const r = sim.replay({ opmode: "x", javaClass: "x" });
    expect(r.meta.cameras).toEqual([expect.objectContaining({ name: "Webcam 1", pitchDeg: cam.pitchDeg, fx: cam.fx, width: cam.width })]);
  });
});
