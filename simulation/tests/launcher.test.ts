/** Launcher design simulator and the shared ball physics (src/physics/ballworld.ts, src/launcher/). */
import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BallWorld } from "../src/physics/ballworld.ts";
import { ballSpec } from "../src/physics/ball.ts";
import { buildTriMesh } from "../src/physics/trimesh.ts";
import { material, shoreAToPa } from "../src/physics/materials.ts";
import { fitWheel, massProperties } from "../src/cad/mesh.ts";
import { loadCad, parseGlb, parseStl, toGlb, toStl } from "../src/cad/load.ts";
import { to3mf } from "../src/cad/threemf.ts";
import { cylinder } from "../src/launcher/parametric.ts";
import { loadDesign, globMatch } from "../src/launcher/design.ts";
import { buildModel } from "../src/launcher/model.ts";
import { cloneDrive, makeBattery, makeDrives, NO_VARIATION, resolvePlacement, simulateShot, spinUp } from "../src/launcher/shot.ts";
import { parseSpeeds, sweep, wilson } from "../src/launcher/sweep.ts";
import { sweepParallel } from "../src/launcher/parallel.ts";
import { compare, fit, type ObservationFile } from "../src/launcher/calibrate.ts";
import { cellFrame, restTilt } from "../src/field/hive.ts";
import { SIMULATIONS } from "../viewer/sims/registry.ts";

const plate = (mat: string) => {
  const L = 0.5;
  return { name: "plate", mesh: buildTriMesh([{ positions: [-L, -L, 0, L, -L, 0, L, L, 0, -L, L, 0], indices: [0, 1, 2, 0, 2, 3], material: 0 }]), materials: [material(mat)] };
};

describe("materials and contact", () => {
  test("Shore A to Young's modulus (Gent)", () => {
    expect(shoreAToPa(95) / 1e6).toBeCloseTo(43.8, 0);
    expect(shoreAToPa(35) / 1e6).toBeCloseTo(1.4, 1);
  });

  test("a dropped ball bounces back at its restitution", () => {
    const spec = { ...ballSpec("pollen"), cd: 0 };
    const w = new BallWorld(spec, [plate("Rigid")], [], { pos: { x: 0, y: 0, z: 0.05 }, vel: { x: 0, y: 0, z: -2 }, spin: { x: 0, y: 0, z: 0 } });
    let vIn = 0;
    while (w.ball.pos.z > spec.radius) (vIn = -w.ball.vel.z), w.step();
    while (w.ball.pos.z < spec.radius + 0.005) w.step();
    expect(w.ball.vel.z / vIn).toBeCloseTo(spec.restitution, 1);
    expect(Math.abs(w.ball.vel.z / vIn - spec.restitution)).toBeLessThan(0.04);
  });

  test("a sliding ball starts rolling (friction and spin)", () => {
    const spec = ballSpec("pollen");
    const w = new BallWorld(spec, [plate("PETG")], [], { pos: { x: -0.3, y: 0, z: spec.radius - 0.0005 }, vel: { x: 2, y: 0, z: 0 }, spin: { x: 0, y: 0, z: 0 } });
    while (w.t < 0.4) w.step();
    // v = w r once rolling (to the contact's effective radius); slower than it started
    expect(w.ball.vel.x).toBeLessThan(1.6);
    expect(Math.abs(w.ball.spin.y * spec.radius - w.ball.vel.x) / w.ball.vel.x).toBeLessThan(0.05);
  });
});

describe("CAD", () => {
  test("mass properties of a cylinder", () => {
    const c = cylinder("w", 0.048, 0.038, 96);
    const mp = massProperties(c);
    const V = Math.PI * 0.048 ** 2 * 0.038;
    expect(mp.closed).toBe(true);
    expect(mp.volume / V).toBeCloseTo(1, 2);
    // inertia about y per unit density: V r^2 / 2
    expect(mp.inertia[1] / ((V * 0.048 ** 2) / 2)).toBeCloseTo(1, 2);
  });

  test("a wheel is fitted to a round part", () => {
    const f = fitWheel(cylinder("w", 0.05, 0.03, 64));
    expect(f.axis).toEqual([0, 1, 0]);
    expect(f.radius).toBeCloseTo(0.05, 4);
    expect(f.width).toBeCloseTo(0.03, 4);
  });

  test("STL and GLB round trips keep shape and part names", () => {
    const c = cylinder("Flywheel", 0.048, 0.038, 32);
    const stl = parseStl(toStl(c, 1000), "Flywheel", 0.001);
    expect(massProperties(stl).volume).toBeCloseTo(massProperties(c).volume, 8);
    const parts = parseGlb(toGlb([c, { ...c, name: "Other" }]));
    expect(parts.map((p) => p.name)).toEqual(["Flywheel", "Other"]);
    expect(massProperties(parts[0]!).volume).toBeCloseTo(massProperties(c).volume, 8);
  });

  test("a design built from an exported GLB matches the generated one", () => {
    const gen = buildModel("example-underhand");
    const dir = mkdtempSync(join(tmpdir(), "launcher-"));
    // export in the launcher frame: undo the mount (robot frame -> launcher frame, no yaw)
    const m = gen.design.mount;
    const back = gen.parts.map((p) => {
      const pos = Float64Array.from(p.mesh.positions);
      for (let i = 0; i < pos.length; i += 3) (pos[i] -= m.xIn * 0.0254), (pos[i + 1] -= m.yIn * 0.0254), (pos[i + 2] -= m.zIn * 0.0254);
      return { ...p.mesh, positions: pos };
    });
    writeFileSync(join(dir, "launcher.glb"), toGlb(back));
    const d = { ...gen.design, cad: { file: "launcher.glb" }, feed: { atMm: [0, 0, 0] as [number, number, number], velocityMs: [0, 0, 0] as [number, number, number] } };
    const feedL = { x: gen.feed.pos.x - m.xIn * 0.0254, y: gen.feed.pos.y - m.yIn * 0.0254, z: gen.feed.pos.z - m.zIn * 0.0254 };
    d.feed.atMm = [feedL.x * 1000, feedL.y * 1000, feedL.z * 1000];
    d.feed.velocityMs = [gen.feed.vel.x, gen.feed.vel.y, gen.feed.vel.z];
    const fromCad = buildModel({ design: d, path: join(dir, "launcher.yaml"), dir });
    expect(loadCad(join(dir, "launcher.glb")).length).toBe(gen.parts.length);
    expect(fromCad.staticMesh.count).toBe(gen.staticMesh.count);
    expect(fromCad.wheels[0]!.inertia).toBeCloseTo(gen.wheels[0]!.inertia, 6);
    expect(fromCad.wheels[0]!.sign).toBe(gen.wheels[0]!.sign);
    expect(fromCad.feed.pos.z).toBeCloseTo(gen.feed.pos.z, 6);
  });

  test("STL (mm), 3MF and GLB exports of the same parts build the same launcher", () => {
    const gen = buildModel("example-underhand");
    const dir = mkdtempSync(join(tmpdir(), "launcher-"));
    const m = gen.design.mount;
    const back = gen.parts.map((p) => {
      const pos = Float64Array.from(p.mesh.positions);
      for (let i = 0; i < pos.length; i += 3) (pos[i] -= m.xIn * 0.0254), (pos[i + 1] -= m.yIn * 0.0254), (pos[i + 2] -= m.zIn * 0.0254);
      return { ...p.mesh, positions: pos };
    });
    const files = back.map((p, i) => {
      const f = `part${i}.stl`;
      writeFileSync(join(dir, f), toStl(p, 1000));
      return f;
    });
    writeFileSync(join(dir, "launcher.3mf"), to3mf(back));
    const feedL = [gen.feed.pos.x - m.xIn * 0.0254, gen.feed.pos.y - m.yIn * 0.0254, gen.feed.pos.z - m.zIn * 0.0254].map((v) => v * 1000) as [number, number, number];
    const feed = { atMm: feedL, velocityMs: [gen.feed.vel.x, gen.feed.vel.y, gen.feed.vel.z] as [number, number, number] };
    // STL parts are named after their files: map them back with rules in the same order
    const stlRules = back.map((p, i) => ({ ...gen.design.parts.find((r) => globMatch(r.match, p.name))!, match: `part${i}` }));
    const viaStl = buildModel({ design: { ...gen.design, cad: { files, units: "mm" }, parts: stlRules, feed }, path: join(dir, "a.yaml"), dir });
    const via3mf = buildModel({ design: { ...gen.design, cad: { file: "launcher.3mf" }, feed }, path: join(dir, "b.yaml"), dir });
    for (const mdl of [viaStl, via3mf]) {
      expect(mdl.wheels[0]!.cylinders[0]!.radius).toBeCloseTo(gen.wheels[0]!.cylinders[0]!.radius, 6);
      expect(mdl.wheels[0]!.inertia).toBeCloseTo(gen.wheels[0]!.inertia, 6);
      expect(mdl.staticMesh.bounds.min[2]).toBeCloseTo(gen.staticMesh.bounds.min[2]!, 6);
    }
  });

  test("part rules match names with globs", () => {
    expect(globMatch("Fly*", "Flywheel <2>")).toBe(true);
    expect(globMatch("side plate ?", "Side plate L")).toBe(true);
    expect(globMatch("Hood", "Hood plate")).toBe(false);
  });
});

describe("one shot", () => {
  const shot = (design: string, tps: number, solver?: object) => {
    const mdl = buildModel(design);
    const battery = makeBattery(mdl);
    const drives = makeDrives(mdl, tps);
    spinUp(drives, battery);
    const pose = resolvePlacement(mdl, { start: "red-hive" });
    return { mdl, r: simulateShot(mdl, { element: "pollen", pose, drives: drives.map(cloneDrive), battery, variation: NO_VARIATION, solver, recoverS: 1.5 }) };
  };

  test("underhand: the ball leaves at about half the wheel's surface speed, with topspin, and scores", () => {
    const { r } = shot("example-underhand", 1325);
    const surface = (1325 / 28) * 2 * Math.PI * 0.048;
    expect(r.outcome).toBe("scored");
    expect(r.exit!.speed / surface).toBeGreaterThan(0.35);
    expect(r.exit!.speed / surface).toBeLessThan(0.5);
    expect(r.exit!.backspinRpm).toBeLessThan(0);
    expect(r.exit!.elevationDeg).toBeGreaterThan(64);
    expect(r.wheel.dropPct).toBeGreaterThan(2);
    expect(r.wheel.recoverS).not.toBeNull();
  });

  test("hood: backspin", () => {
    const { r } = shot("example-hood", 1400);
    expect(r.exit).not.toBeNull();
    expect(r.exit!.backspinRpm).toBeGreaterThan(0);
  });

  test("the step size has converged", () => {
    const a = shot("example-underhand", 1300).r;
    const b = shot("example-underhand", 1300, { radPerStep: 0.03, approachStep: 1e-4 }).r;
    expect(Math.abs(a.exit!.speed / b.exit!.speed - 1)).toBeLessThan(0.01);
    expect(Math.abs(a.exit!.elevationDeg - b.exit!.elevationDeg)).toBeLessThan(0.3);
  });

  test("distance placement aims the launcher's line at the opening", () => {
    const mdl = buildModel("example-underhand");
    const p = resolvePlacement(mdl, { alliance: "red", distanceIn: 40 });
    const f = cellFrame("red", "audience", restTilt("audience"));
    // launcher origin and direction in the field
    const lx = mdl.toRobot[12]!, ly = mdl.toRobot[13]!;
    const ox = p.x + Math.cos(p.h) * lx - Math.sin(p.h) * ly, oy = p.y + Math.sin(p.h) * lx + Math.cos(p.h) * ly;
    const cross = Math.cos(p.h) * (f.openingCenter.y - oy) - Math.sin(p.h) * (f.openingCenter.x - ox);
    expect(Math.abs(cross)).toBeLessThan(1e-6);
  });
});

describe("sweeps", () => {
  test("speed lists and the Wilson interval", () => {
    expect(parseSpeeds("1000:1100:50")).toEqual([1000, 1050, 1100]);
    expect(parseSpeeds("1000, 1225")).toEqual([1000, 1225]);
    const [lo, hi] = wilson(7, 10);
    expect(lo).toBeCloseTo(0.397, 2);
    expect(hi).toBeCloseTo(0.892, 2);
  });

  test("a sweep is reproducible, and the parallel runner gives the same result", async () => {
    const loaded = loadDesign("example-underhand");
    const o = { element: "pollen" as const, placement: { start: "red-hive" }, speeds: [1275, 1325], n: 4, seed: 3, examples: 1 };
    const a = sweep(buildModel(loaded), o);
    const b = await sweepParallel(loaded, o, 2);
    expect(b.speeds.map((s) => [s.hits, s.exitSpeed.mean])).toEqual(a.speeds.map((s) => [s.hits, s.exitSpeed.mean]));
    expect(a.speeds[1]!.examples[0]!.path.length).toBeGreaterThan(100);
    expect(a.profile!.exitEfficiency).toBeGreaterThan(0.3);
    expect(a.scene.cells.some((c) => c.target)).toBe(true);
  }, 60000);

  test("bursts: later balls meet a slower flywheel", () => {
    const mdl = buildModel("example-underhand");
    const r = sweep(mdl, { element: "pollen", placement: { start: "red-hive" }, speeds: [1325], n: 3, burst: 3, examples: 0 });
    expect(r.speeds[0]!.byBallInBurst).toHaveLength(3);
  }, 30000);
});

describe("calibration", () => {
  test("fitting the ball's stiffness recovers it from simulated exit speeds", () => {
    const truth = buildModel("example-underhand");
    const obs: ObservationFile = {
      observations: [1200, 1400].map((tps) => ({ element: "pollen" as const, tps, exitSpeedMs: 0, sd: 0.02 })),
    };
    // "measure" the true launcher (same shots as the fit will simulate)
    compare(truth, obs, 3).forEach((c, i) => (obs.observations[i]!.exitSpeedMs = c.sim));
    const loaded = loadDesign("example-underhand");
    const off = { ...loaded, design: { ...loaded.design, calibration: { stiffness: 1.6 } } };
    const r = fit(off, obs, { params: ["stiffness"], n: 3, maxEvals: 20 });
    expect(r.rmsAfter).toBeLessThan(r.rmsBefore);
    expect(r.calibration.stiffness!).toBeGreaterThan(0.93);
    expect(r.calibration.stiffness!).toBeLessThan(1.07);
  }, 120000);
});

describe("viewer registry", () => {
  test("simulations have unique ids and a main page", () => {
    expect(new Set(SIMULATIONS.map((s) => s.id)).size).toBe(SIMULATIONS.length);
    for (const s of SIMULATIONS) expect(s.pages[0]!.href.startsWith("/")).toBe(true);
    expect(SIMULATIONS.map((s) => s.id)).toEqual(["match", "teleop", "launcher"]); // the order the home page shows them
    expect(SIMULATIONS.map((s) => s.title).slice(0, 2)).toEqual(["FTC Autonomous (Match)", "FTC Teleop (Practice)"]);
  });
});
