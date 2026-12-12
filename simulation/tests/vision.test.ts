/** Vision (fast camera mode): a vision-driven OpMode, motion blur and occlusion on the real field. */
import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { compileOpMode, runMatch } from "../src/sim/run.ts";
import { Simulation } from "../src/sim/simulation.ts";
import { loadRobotConfig } from "../src/robot/config.ts";
import { defaultScenario } from "../src/sim/scenario.ts";
import { cameraPose, detectTags } from "../src/sensors/camera.ts";
import { cellBox, cellFrame } from "../src/field/hive.ts";
import { Rng } from "../src/sim/rng.ts";

// The approach and its tolerances were tuned on the starter bot's first box (17.5 x 17 x 15 in);
// these tests are about the camera, so they keep it.
const robot = { ...loadRobotConfig(join(import.meta.dir, "../configs/robots/starter-bot.yaml")), lengthIn: 17.5, widthIn: 17.0, heightIn: 15.0 };
const cam = robot.cameras![0]!;

describe("vision", () => {
  test(
    "a vision-driven auto: blur hides tags in a fast spin; it locks on, approaches and ranges correctly",
    async () => {
      const op = await compileOpMode("vision.VisionApproach", [join(import.meta.dir, "java")]);
      const start = { alliance: "red" as const, xIn: -60.6, yIn: -36, heading: 22.9 };
      const r = await runMatch(op, robot, defaultScenario(start, 1), { record: true });
      expect(r.result.crashed).toBeNull();
      const out = r.replay!.log.map((l) => l.msg);
      const fast = /^fast (\d+)\/(\d+)$/.exec(out.find((l) => l.startsWith("fast"))!)!;
      expect(Number(fast[2])).toBeGreaterThan(50);
      expect(Number(fast[1])).toBeLessThan(Number(fast[2]) * 0.1);
      expect(out.some((l) => l.startsWith("locked"))).toBe(true);
      const range = Number(/^arrived range=([\d.]+)/.exec(out.find((l) => l.startsWith("arrived"))!)![1]);
      expect(range).toBeLessThanOrEqual(50);
      expect(range).toBeGreaterThan(40);
      // the reported range matches the true geometry: FTC range = hypot(x right, y forward) in the
      // (pitched) camera frame, inches
      const f = r.result.final;
      const cp = cameraPose(cam, f.xIn * 0.0254, f.yIn * 0.0254, (f.headingDeg * Math.PI) / 180);
      const tag = cellFrame("red", "audience", 0).tags.find((t) => t.id === 35);
      expect(tag).toBeDefined();
      const d = { x: tag!.center.x - cp.pos.x, y: tag!.center.y - cp.pos.y, z: tag!.center.z - cp.pos.z };
      const dot = (a: typeof d, b: typeof d) => a.x * b.x + a.y * b.y + a.z * b.z;
      const trueRange = Math.hypot(dot(d, cp.right), dot(d, cp.fwd)) / 0.0254;
      expect(Math.abs(range - trueRange)).toBeLessThan(3); // noise, and the robot settles after the last frame
    },
    60_000,
  );

  test("occlusion: from the red wall the red HIVE's cells hide the blue far cell's tags", async () => {
    const s: any = await Simulation.create(robot, defaultScenario({ alliance: "red", xIn: -60, yIn: -60, heading: 0 }, 1), { record: false });
    try {
      const frames = (["red", "blue"] as const).flatMap((a) => (["audience", "far"] as const).map((sd) => cellFrame(a, sd, s.hives[a].tilt)));
      const tags = frames.flatMap((f) => f.tags);
      // a high-resolution camera at decimation 1, so the far tags are big enough to decode when nothing is in the way
      const port: any = { width: cam.width * 2, height: cam.height * 2 };
      const quiet = { rangeNoise: 0, angleNoiseDeg: 0, dropout: 0, extraLatency: 0 };
      const cp = cameraPose(cam, -64 * 0.0254, 8 * 0.0254, 0);
      const all = detectTags(cam, port, cp, tags, quiet, new Rng(1), 0, undefined, null, 1).map((d) => d.id);
      const seen = detectTags(cam, port, cp, tags, quiet, new Rng(1), 0, undefined, s.lineBlocker(frames.map(cellBox)), 1).map((d) => d.id);
      expect(all).toEqual(expect.arrayContaining([42, 43, 44, 45]));
      for (const id of [42, 43, 44, 45]) expect(seen).not.toContain(id);
      for (const id of [34, 35, 36, 37, 30, 31, 32, 33]) expect(seen).toContain(id); // our own cells stay visible
    } finally {
      s.free();
    }
  });
});
