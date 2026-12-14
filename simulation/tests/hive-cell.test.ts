/**
 * The HIVE's CELL contact physics shared by both simulators (src/field/cellContact.ts): balls
 * meeting balls, the CELL keeping or returning a ball by its spin, where resting balls lie, spin in
 * flight, the match simulator's hand-off and the hit-rate fit's retention.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { BallWorld, DEFAULT_BALL_MATERIAL } from "../src/physics/ballworld.ts";
import { ballSpec } from "../src/physics/ball.ts";
import { CellEpisode, cellKey, cellScene, hiveBallSpec, nearCells, packCell, ZONE_MARGIN, type RestingBall } from "../src/field/cellContact.ts";
import { cellFrame, restTilt } from "../src/field/hive.ts";
import { insideCell } from "../src/field/hiveMesh.ts";
import { launchSpin, makeProjectile, stepProjectile } from "../src/mechanisms/projectile.ts";
import { Simulation } from "../src/sim/simulation.ts";
import { loadRobotConfig, validateRobot, type LauncherConfig } from "../src/robot/config.ts";
import { defaultScenario } from "../src/sim/scenario.ts";
import { resolveStart } from "../src/sim/starts.ts";
import { setHost } from "../src/sdk/host.ts";
import { fitHitRate, retention } from "../src/calib/hitrate.ts";
import type { LaunchState } from "../src/sim/simulation.ts";
import type { V3 } from "../src/field/geometry.ts";

const ROBOTS = join(import.meta.dir, "../configs/robots");
const starter = loadRobotConfig(join(ROBOTS, "starter-bot.yaml"));
const zero = { x: 0, y: 0, z: 0 };

// the red audience CELL, raised, and a shot arriving through the middle of its opening
const F = cellFrame("red", "audience", restTilt("audience"));
const h = Math.hypot(F.along.x, F.along.y);
const inward = { x: -F.along.x / h, y: -F.along.y / h };
/** A ball that reaches the opening's centre at `speed` m/s, `descentDeg` below horizontal, 0.15 s after it starts (ignoring drag). */
function arrival(speed: number, descentDeg: number): { pos: V3; vel: V3 } {
  const d = (descentDeg * Math.PI) / 180;
  const T = 0.15;
  const g = -9.81;
  const v0 = { x: inward.x * speed * Math.cos(d), y: inward.y * speed * Math.cos(d), z: -speed * Math.sin(d) - g * T };
  const tgt = { x: F.openingCenter.x, y: F.openingCenter.y, z: F.openingCenter.z - 0.05 };
  return { pos: { x: tgt.x - v0.x * T, y: tgt.y - v0.y * T, z: tgt.z - v0.z * T - 0.5 * g * T * T }, vel: v0 };
}
/** Backspin (rpm, + = backspin) about the arrival's cross axis, as a spin vector. */
const backspin = (rpm: number): V3 => {
  const w = (rpm * 2 * Math.PI) / 60;
  return { x: inward.y * w, y: -inward.x * w, z: 0 };
};

describe("ball on ball", () => {
  test("a head-on hit conserves momentum and bounces at the balls' restitution", () => {
    const spec = { ...ballSpec("pollen"), cd: 0 };
    const other = { name: "b", spec, state: { pos: { x: 0.2, y: 0, z: 1 }, vel: { x: -1, y: 0, z: 0 }, spin: { ...zero } }, material: DEFAULT_BALL_MATERIAL };
    const w = new BallWorld(spec, [], [], { pos: { x: 0, y: 0, z: 1 }, vel: { x: 1, y: 0, z: 0 }, spin: { ...zero } }, {}, [other]);
    // both fall together, so gravity does not enter the hit
    while (w.t < 0.3) w.step();
    const [a, b] = w.balls;
    expect(a!.state.vel.x + b!.state.vel.x).toBeCloseTo(0, 6);
    expect(a!.state.vel.z).toBeCloseTo(b!.state.vel.z, 6);
    expect(-a!.state.vel.x / 1).toBeCloseTo(spec.restitution, 1);
    expect(b!.state.vel.x).toBeGreaterThan(0);
  });

  test("a resting ball sleeps, is woken by a hit and is pushed away", () => {
    const spec = ballSpec("nectar");
    const resting = packCell(F, [spec.radius]).map((pos): RestingBall => ({ alliance: "red", side: "audience", kind: "nectar", pos }));
    const scene = cellScene({ tilts: { red: restTilt("audience"), blue: restTilt("far") }, resting });
    const p0 = { ...resting[0]!.pos };
    const s = arrival(4, 40);
    const w = new BallWorld(hiveBallSpec("pollen"), scene.bodies, [], { ...s, spin: { ...zero } }, {}, scene.others);
    expect(w.isAsleep(1)).toBe(true);
    let woke = false;
    while (w.t < 1.2) {
      w.step();
      if (!w.isAsleep(1)) woke = true;
    }
    expect(woke).toBe(true);
    const p1 = w.balls[1]!.state.pos;
    expect(Math.hypot(p1.x - p0.x, p1.y - p0.y, p1.z - p0.z)).toBeGreaterThan(0.001);
  });
});

describe("resting balls", () => {
  test("pack inside the CELL without overlapping, lowest (the back corner) first", () => {
    const r = hiveBallSpec("nectar").radius;
    const pos = packCell(F, Array(7).fill(r));
    for (const p of pos) expect(insideCell(F, p, r * 0.9)).toBe(true);
    for (let i = 0; i < pos.length; i++)
      for (let j = i + 1; j < pos.length; j++) expect(Math.hypot(pos[i]!.x - pos[j]!.x, pos[i]!.y - pos[j]!.y, pos[i]!.z - pos[j]!.z)).toBeGreaterThanOrEqual(2 * r);
    expect(pos[0]!.z).toBeLessThanOrEqual(Math.min(...pos.map((p) => p.z)) + 1e-9);
    // cached, and copies
    const again = packCell(F, Array(7).fill(r));
    expect(again).toEqual(pos);
    again[0]!.x += 1;
    expect(packCell(F, Array(7).fill(r))[0]).toEqual(pos[0]!);
  });
});

describe("a CELL keeps or returns a ball by its spin", () => {
  const scene = () => cellScene({ tilts: { red: restTilt("audience"), blue: restTilt("far") } });
  const run = (rpm: number, kind: "pollen" | "nectar" = "pollen") => {
    const sc = scene();
    const s = arrival(5, 50);
    // fly it to where the match simulator hands it over
    const pr = makeProjectile(0, kind === "pollen" ? "pollen" : "nectarRed", s.pos, s.vel, 0, "t", backspin(rpm));
    while (!nearCells(sc.cells, pr.pos, ZONE_MARGIN)) stepProjectile(pr, 0.001);
    const target = sc.cells.find((c) => c.key === cellKey("red", "audience"))!;
    const ep = new CellEpisode(hiveBallSpec(kind), { pos: pr.pos, vel: pr.vel, spin: pr.spin }, sc, target, 0);
    return ep.advanceTo(10);
  };
  for (const kind of ["pollen", "nectar"] as const) {
    test(`${kind}: topspin and no spin stay in; heavy backspin rolls back up the floor and out`, () => {
      for (const rpm of [-3000, 0]) {
        const end = run(rpm, kind)!;
        expect(end.kind).toBe("scored");
        expect(end.verdict!.cell.key).toBe("red-audience");
      }
      for (const rpm of [3000, 4500]) {
        const end = run(rpm, kind)!;
        expect(end.kind).toBe("left");
        expect(end.verdict?.result).toBe("bounced-out");
        if (end.kind === "left") expect(insideCell(F, end.state.pos, 0)).toBe(false);
      }
    });
  }
});

describe("spin in flight", () => {
  test("no spin: the drag-only flight, bit for bit; backspin lifts, topspin drops", () => {
    const v = { x: 5, y: 0, z: 5 };
    const fly = (spin?: V3) => {
      const p = makeProjectile(1, "pollen", { x: 0, y: 0, z: 0.3 }, v, 0, "t", spin);
      for (let i = 0; i < 500; i++) stepProjectile(p, 0.001);
      return p;
    };
    // the drag-only formula, written out
    const ref = makeProjectile(1, "pollen", { x: 0, y: 0, z: 0.3 }, v, 0, "t");
    for (let i = 0; i < 500; i++) {
      const s = Math.hypot(ref.vel.x, ref.vel.y, ref.vel.z);
      ref.vel.x += -ref.k * s * ref.vel.x * 0.001;
      ref.vel.y += -ref.k * s * ref.vel.y * 0.001;
      ref.vel.z += (-9.81 - ref.k * s * ref.vel.z) * 0.001;
      ref.pos.x += ref.vel.x * 0.001;
      ref.pos.y += ref.vel.y * 0.001;
      ref.pos.z += ref.vel.z * 0.001;
    }
    const plain = fly();
    expect(plain.pos).toEqual(ref.pos);
    const back = fly(launchSpin(0, 200, 0));
    const top = fly(launchSpin(0, -200, 0));
    expect(back.pos.z).toBeGreaterThan(plain.pos.z + 0.02);
    expect(top.pos.z).toBeLessThan(plain.pos.z - 0.02);
    // sidespin curves it (counter-clockwise from above: to the left of +x is +y)
    expect(fly(launchSpin(0, 0, 200)).pos.y).toBeGreaterThan(0.01);
  });

  test("a launcher's spin setting is validated", () => {
    const bad = structuredClone(starter);
    bad.launchers![0]!.spin = { backspinRatio: 9 };
    expect(() => validateRobot(bad)).toThrow(/spin/);
  });
});

describe("the match simulator at the HIVE", () => {
  let sim: Simulation | null = null;
  afterEach(() => {
    setHost(null);
    sim?.free();
    sim = null;
  });
  const shoot = async (rpm: number, mode: "physics" | "opening" = "physics", keepNectar = false) => {
    sim = await Simulation.create(starter, defaultScenario(resolveStart("red-hive"), 1), { record: true, hiveContact: mode });
    setHost(sim);
    sim.markInitDone();
    if (!keepNectar) sim.testEmptyCell("red");
    sim.testRunTo(0.5);
    const s = arrival(5, 50);
    const id = sim.testShoot("pollen", s.pos, s.vel, backspin(rpm));
    sim.testRunTo(4);
    return { id, r: sim.testShotResult(id), res: sim.result() };
  };

  test("a ball without heavy backspin settles in our raised CELL and scores", async () => {
    const { r, res } = await shoot(0);
    expect(r).toEqual({ result: "cell", state: "cell", cell: "red-audience" });
    expect(res.shotsInCell).toBe(1);
    expect(res.shotsBouncedOut).toBe(0);
  });

  test("heavy backspin: in, back out, and onto the field as a ball", async () => {
    const { r, res } = await shoot(4500);
    expect(r.result).toBe("bounced-out");
    expect(r.state).toBe("field");
    expect(res.shotsInCell).toBe(0);
    expect(res.shotsBouncedOut).toBe(1);
    expect(res.timeline.some((e) => e.type === "bounce_out")).toBe(true);
    expect(sim!.cellMass("red", "audience")).toBe(0);
  });

  test("--hive-contact opening: crossing the opening is in, whatever the spin", async () => {
    const { r } = await shoot(4500, "opening");
    expect(r.result).toBe("cell");
  });

  test("with the 3 NECTAR it starts with, a ball lands on them and stays", async () => {
    const { r } = await shoot(0, "physics", true);
    expect(r.result).toBe("cell");
    expect(sim!.cellMass("red", "audience")).toBeCloseTo(3 * 0.041 + 0.025, 4);
  });
});

describe("hit-rate fit with the CELL physics", () => {
  const base = starter.launchers!.find((x) => x.name === "pollen")!;
  const surface = (1225 / (28 / (2 * Math.PI))) * base.flywheelRadiusIn * 0.0254;
  const launches: LaunchState[] = [{ launcher: "pollen", surface, x: -0.2477, y: -1.4541, z: 0.3302, heading: Math.PI / 2, vx: 0, vy: 0 }];
  const o = { alliance: "red" as const, hiveUp: { red: "audience" as const, blue: "far" as const }, samples: 40, retentionSamples: 24 };
  const withSpin = (ratio: number): LauncherConfig => ({ ...base, exitEfficiency: 0.55, spin: { backspinRatio: ratio } });

  test("the share of crossing balls that stay falls with backspin", () => {
    const p = { exitEfficiency: 0.55, speedPct: 0, angleDeg: 0 };
    const none = retention(withSpin(0), launches, p, o);
    expect(none.n).toBe(24);
    expect(none.rate).toBeGreaterThan(0.8);
    // a lot of backspin: aim it again (backspin lifts it), then most come back out
    const heavy = withSpin(2.5);
    const fit = fitHitRate(heavy, launches, 0.2, { ...o, retentionSamples: 16 });
    expect(fit.retention).toBeLessThan(none.rate - 0.3);
  }, 180_000);

  test("the fit reaches the target rate with the retention included", () => {
    const fit = fitHitRate(withSpin(0.8), launches, 0.6, o);
    expect(Math.abs(fit.after.rate - 0.6)).toBeLessThan(0.04);
    expect(fit.crossingTarget).toBeCloseTo(0.6 / fit.retention, 6);
  }, 180_000);
});

// ZONE_MARGIN is what both simulators hand balls over at; a ball inside it is near a CELL
test("the hand-over margin is a few ball diameters", () => {
  expect(ZONE_MARGIN).toBeGreaterThan(0.05);
  expect(ZONE_MARGIN).toBeLessThan(0.3);
});
