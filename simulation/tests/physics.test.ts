/** Physics, field geometry and sensor models. */
import { afterEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { Simulation } from "../src/sim/simulation.ts";
import { loadRobotConfig } from "../src/robot/config.ts";
import { defaultScenario, type StartPose } from "../src/sim/scenario.ts";
import { setHost } from "../src/sdk/host.ts";
import type { MotorPort } from "../src/sdk/ports.ts";
import { cellFrame, crossesOpening, restTilt, segmentHitsBox } from "../src/field/hive.ts";
import { HIVE, m } from "../src/field/spec.ts";
import { cameraPose, detectTags } from "../src/sensors/camera.ts";
import { makeProjectile, stepProjectile } from "../src/mechanisms/projectile.ts";
import { Rng } from "../src/sim/rng.ts";
import { footprint } from "../src/field/geometry.ts";

const robot = loadRobotConfig(join(import.meta.dir, "../configs/robots/starter-bot.yaml"));
let sim: Simulation | null = null;
afterEach(() => {
  setHost(null);
  sim?.free();
  sim = null;
});

async function make(start: StartPose = { alliance: "red", xIn: -40, yIn: -50, heading: 0 }) {
  sim = await Simulation.create(robot, defaultScenario(start, 1), { record: false });
  setHost(sim);
  sim.waitForStart();
  return sim;
}

/** Sets hardware powers for a robot-frame command, as a mecanum OpMode with left motors reversed would. */
function drive(s: Simulation, fwd: number, left: number, turn: number) {
  const lf = fwd - left - turn;
  const rf = fwd + left + turn;
  const lb = fwd + left - turn;
  const rb = fwd - left + turn;
  const set = (n: string, p: number, reversed: boolean) => ((s.device(n) as MotorPort).power = reversed ? -p : p);
  set("left_front_drive", lf, true);
  set("right_front_drive", rf, false);
  set("left_back_drive", lb, true);
  set("right_back_drive", rb, false);
}

describe("mecanum drivetrain", () => {
  test("strafing moves sideways without turning", async () => {
    const s = await make();
    drive(s, 0, 0.6, 0);
    const p0 = s.truePose();
    s.sleep(1);
    const p1 = s.truePose();
    expect(p1.y - p0.y).toBeGreaterThan(0.5); // left = +y at heading 0
    expect(Math.abs(p1.x - p0.x)).toBeLessThan(0.01);
    expect(Math.abs(p1.h - p0.h)).toBeLessThan(0.01);
  });

  test("turning in place matches wheel kinematics", async () => {
    const s = await make();
    drive(s, 0, 0, 0.5);
    s.sleep(0.6);
    const h0 = s.truePose().h;
    s.sleep(0.2);
    const w = (s.truePose().h - h0) / 0.2;
    // no-slip yaw rate = wheel surface speed / (lx + ly); wheel speed scales with power
    const lx = m(robot.drivetrain.wheelbaseIn / 2);
    const ly = m(robot.drivetrain.trackWidthIn / 2);
    // free speed is rated at 12 V; the scenario battery is 13 V
    const freeSurface = ((312 * 2 * Math.PI) / 60) * m(robot.drivetrain.wheelRadiusIn) * (13 / 12);
    expect(w).toBeGreaterThan(0);
    expect(w).toBeLessThan((0.5 * freeSurface) / (lx + ly));
    expect(w).toBeGreaterThan((0.5 * freeSurface * 0.7) / (lx + ly));
  });

  test("BRAKE stops the robot faster than FLOAT", async () => {
    const coast = async (zp: "BRAKE" | "FLOAT") => {
      const s = await make();
      for (const n of ["left_front_drive", "right_front_drive", "left_back_drive", "right_back_drive"]) (s.device(n) as MotorPort).zeroPower = zp;
      drive(s, 1, 0, 0);
      s.sleep(0.8);
      drive(s, 0, 0, 0);
      const x0 = s.truePose().x;
      s.sleep(1);
      const d = s.truePose().x - x0;
      setHost(null);
      s.free();
      sim = null;
      return d;
    };
    const brake = await coast("BRAKE");
    const float = await coast("FLOAT");
    expect(brake).toBeGreaterThan(0);
    expect(float).toBeGreaterThan(brake * 1.5);
  });

  test("walls stop the robot", async () => {
    const s = await make({ alliance: "red", xIn: -50, yIn: -50, heading: 180 });
    drive(s, 1, 0, 0);
    s.sleep(2);
    const p = s.truePose();
    // robot centre can get no closer to the red wall than half its length
    expect(p.x).toBeGreaterThan(m(-72 + robot.lengthIn / 2) - 0.01);
  });
});

describe("start placement", () => {
  test("xIn: wall puts the robot flush against its alliance wall", async () => {
    for (const alliance of ["red", "blue"] as const) {
      const s = await make({ alliance, xIn: "wall", yIn: alliance === "red" ? -36 : 36, heading: `aim:${alliance}` });
      const p = s.startPose();
      const fp = footprint(p.x / 0.0254, p.y / 0.0254, p.h, robot.lengthIn, robot.widthIn);
      const xs = fp.map((q) => q.x);
      if (alliance === "red") expect(Math.min(...xs)).toBeCloseTo(-72, 6);
      else expect(Math.max(...xs)).toBeCloseTo(72, 6);
      expect(s.result().startViolations).toEqual([]);
      setHost(null);
      s.free();
      sim = null;
    }
  });

  test("yIn: wall puts the robot flush against the end wall behind its HIVE's raised cell", async () => {
    // red's raised cell is at the audience end (-y), blue's at the far end (+y)
    for (const alliance of ["red", "blue"] as const) {
      const s = await make({ alliance, xIn: alliance === "red" ? -12.75 : 12.75, yIn: "wall", heading: `aim:${alliance}` });
      const p = s.startPose();
      const fp = footprint(p.x / 0.0254, p.y / 0.0254, p.h, robot.lengthIn, robot.widthIn);
      const ys = fp.map((q) => q.y);
      if (alliance === "red") expect(Math.min(...ys)).toBeCloseTo(-72, 6);
      else expect(Math.max(...ys)).toBeCloseTo(72, 6);
      // facing straight up the HIVE at its raised cell
      expect(Math.abs(Math.sin(p.h))).toBeCloseTo(1, 6);
      expect(Math.sign(Math.sin(p.h))).toBe(alliance === "red" ? 1 : -1);
      expect(s.result().startViolations).toEqual([]);
      setHost(null);
      s.free();
      sim = null;
    }
  });

  test("a start cannot be flush against two walls", async () => {
    await expect(make({ alliance: "red", xIn: "wall", yIn: "wall", heading: 0 })).rejects.toThrow(/one wall/);
  });

  test("a start away from the wall breaks G304.C", async () => {
    const s = await make({ alliance: "red", xIn: -40, yIn: -40, heading: 0 });
    expect(s.result().startViolations.some((v) => v.startsWith("G304.C"))).toBe(true);
  });
});

describe("HIVE geometry", () => {
  test("raised cell opening bottom is at 53.5 in (manual)", () => {
    const f = cellFrame("red", "audience", restTilt("audience"));
    const lowest = Math.min(...f.opening.map((p) => p.z));
    expect(lowest / 0.0254).toBeCloseTo(HIVE.upOpeningBottomIn, 1);
  });

  test("the field is 180-degree symmetric: red audience cell mirrors blue far cell", () => {
    const r = cellFrame("red", "audience", restTilt("audience"));
    const b = cellFrame("blue", "far", restTilt("far"));
    expect(r.openingCenter.x).toBeCloseTo(-b.openingCenter.x, 6);
    expect(r.openingCenter.y).toBeCloseTo(-b.openingCenter.y, 6);
    expect(r.openingCenter.z).toBeCloseTo(b.openingCenter.z, 6);
  });

  test("a ball dropping through the opening enters; one passing beside it does not", () => {
    const f = cellFrame("red", "audience", restTilt("audience"));
    const c = f.openingCenter;
    // the opening faces outward along `along`: approach from outside, moving inward
    const out = { x: c.x + f.along.x * 0.1, y: c.y + f.along.y * 0.1, z: c.z + f.along.z * 0.1 };
    const inn = { x: c.x - f.along.x * 0.1, y: c.y - f.along.y * 0.1, z: c.z - f.along.z * 0.1 };
    expect(crossesOpening(f, out, inn, 0.035)).not.toBeNull();
    const side = (p: typeof c) => ({ x: p.x + 0.5, y: p.y, z: p.z });
    expect(crossesOpening(f, side(out), side(inn), 0.035)).toBeNull();
    // leaving the cell is not an entry
    expect(crossesOpening(f, inn, out, 0.035)).toBeNull();
  });
});

describe("camera (fast mode)", () => {
  test("a tag straight ahead is detected at the right range and bearing", () => {
    const cam = { ...robot.cameras![0]!, pitchDeg: 0, zIn: 0 };
    const tag = { id: 1, center: { x: 1, y: 0, z: 0 }, normal: { x: -1, y: 0, z: 0 }, up: { x: 0, y: 0, z: 1 }, right: { x: 0, y: -1, z: 0 } };
    const cp = cameraPose(cam, -m(cam.xIn), 0, 0);
    const port: any = { width: 640, height: 480 };
    const d = detectTags(cam, port, cp, [tag as any], { rangeNoise: 0, angleNoiseDeg: 0, dropout: 0, extraLatency: 0 }, new Rng(1), 0);
    expect(d.length).toBe(1);
    expect(d[0]!.range).toBeCloseTo(1 / 0.0254, 3);
    expect(d[0]!.bearing).toBeCloseTo(0, 6);
    expect(d[0]!.cx).toBeCloseTo(320, 6);
    // behind the camera or facing away: not detected
    const away = { ...tag, normal: { x: 1, y: 0, z: 0 } };
    expect(detectTags(cam, port, cp, [away as any], { rangeNoise: 0, angleNoiseDeg: 0, dropout: 0, extraLatency: 0 }, new Rng(1), 0).length).toBe(0);
  });

  const quiet = { rangeNoise: 0, angleNoiseDeg: 0, dropout: 0, extraLatency: 0 };
  const ahead = () => {
    const cam = { ...robot.cameras![0]!, pitchDeg: 0, zIn: 0, exposureMs: 10 };
    const tag = { id: 1, center: { x: 1, y: 0, z: 0 }, normal: { x: -1, y: 0, z: 0 }, up: { x: 0, y: 0, z: 1 }, right: { x: 0, y: -1, z: 0 } };
    return { cam, tag: tag as any, cp: cameraPose(cam, -m(cam.xIn), 0, 0), port: { width: 640, height: 480 } as any };
  };

  test("motion blur: a fast turn loses the tag, a slow one keeps it", () => {
    const { cam, tag, cp, port } = ahead();
    const seen = (yawRate: number) => {
      const rng = new Rng(3);
      let n = 0;
      for (let i = 0; i < 200; i++) n += detectTags(cam, port, cp, [tag], quiet, rng, 0, { vx: 0, vy: 0, yawRate }).length;
      return n / 200;
    };
    expect(seen(0)).toBe(1);
    // a 3.25 in tag at 1 m is ~51 px wide; smear = 622 px/rad * yawRate * 10 ms
    expect(seen(0.3)).toBe(1); // 1.9 px
    expect(seen(4)).toBeLessThan(0.1); // 25 px, half the tag: nearly always lost
    expect(seen(5)).toBe(0); // 31 px: never decodes
    const mid = seen(2.2);
    expect(mid).toBeGreaterThan(0.05);
    expect(mid).toBeLessThan(0.95);
    // a shorter exposure tolerates the fast turn
    const fast = { ...cam, exposureMs: 2 };
    expect(detectTags(fast, port, cp, [tag], quiet, new Rng(1), 0, { vx: 0, vy: 0, yawRate: 5 }).length).toBe(1);
  });

  test("occlusion: any blocked point of the tag (or its white border) hides it", () => {
    const { cam, tag, cp, port } = ahead();
    let calls = 0;
    expect(detectTags(cam, port, cp, [tag], quiet, new Rng(1), 0, undefined, () => (calls++, false)).length).toBe(1);
    expect(calls).toBe(36); // a 6 x 6 grid, 0.8 in apart: no HIVE leg fits between
    let k = 0;
    expect(detectTags(cam, port, cp, [tag], quiet, new Rng(1), 0, undefined, () => ++k === 3).length).toBe(0);
  });

  test("segment vs cell box", () => {
    const b = { center: { x: 0, y: 0, z: 0 }, axes: [{ x: 1, y: 0, z: 0 }, { x: 0, y: 1, z: 0 }, { x: 0, y: 0, z: 1 }] as any, half: [1, 1, 1] as [number, number, number] };
    expect(segmentHitsBox({ x: -5, y: 0, z: 0 }, { x: 1, y: 0, z: 0 }, 10, b)).toBe(true);
    expect(segmentHitsBox({ x: -5, y: 0, z: 0 }, { x: 1, y: 0, z: 0 }, 3.9, b)).toBe(false); // stops short
    expect(segmentHitsBox({ x: -5, y: 1.5, z: 0 }, { x: 1, y: 0, z: 0 }, 10, b)).toBe(false); // passes beside
    expect(segmentHitsBox({ x: 5, y: 0, z: 0 }, { x: 1, y: 0, z: 0 }, 10, b)).toBe(false); // pointing away
  });
});

describe("projectiles", () => {
  test("drag shortens the range compared with a vacuum", () => {
    const v = 6;
    const a = (45 * Math.PI) / 180;
    const p = makeProjectile(1, "pollen", { x: 0, y: 0, z: 0.0356 }, { x: v * Math.cos(a), y: 0, z: v * Math.sin(a) }, 0, "test");
    while (p.pos.z > 0.0355 || p.vel.z > 0) stepProjectile(p, 0.001);
    const vacuum = (v * v) / 9.81;
    expect(p.pos.x).toBeLessThan(vacuum);
    expect(p.pos.x).toBeGreaterThan(vacuum * 0.8);
  });
});
