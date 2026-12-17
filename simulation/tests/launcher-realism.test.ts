/**
 * What the team saw on the real launchers (doc/simulation/LAUNCHER-SIM.md, "Holes, compression and
 * a frame that gives"): POLLEN's holes make each shot depend on how the ball entered, tighter
 * compression slows the flywheel more and spreads shots more, and a frame that flexes spreads them.
 */
import { describe, expect, test } from "bun:test";
import { BallWorld, circleOverlap, rotateByQ } from "../src/physics/ballworld.ts";
import { ballSpec, holePattern } from "../src/physics/ball.ts";
import { buildTriMesh } from "../src/physics/trimesh.ts";
import { material } from "../src/physics/materials.ts";
import { loadDesign, type LauncherDesign } from "../src/launcher/design.ts";
import { buildModel } from "../src/launcher/model.ts";
import { cloneDrive, makeBattery, makeDrives, NO_VARIATION, resolvePlacement, sampleShotVariation, simulateShot, spinUp, type ShotResult } from "../src/launcher/shot.ts";
import { Rng } from "../src/sim/rng.ts";

const sd = (a: number[]) => {
  const m = a.reduce((x, y) => x + y, 0) / a.length;
  return Math.sqrt(a.reduce((x, y) => x + (y - m) ** 2, 0) / (a.length - 1));
};
const mean = (a: number[]) => a.reduce((x, y) => x + y, 0) / a.length;

/** Shots of a variant of a design: everything fixed but the ball's orientation (and the frame's play). */
function shots(name: string, change: (d: LauncherDesign) => void, n: number, tps = 1300): ShotResult[] {
  const ld = loadDesign(name);
  const design = structuredClone(ld.design);
  change(design);
  const mdl = buildModel({ ...ld, design });
  const drives = makeDrives(mdl, tps);
  spinUp(drives, makeBattery(mdl));
  const pose = resolvePlacement(mdl, { start: "red-hive" });
  const rng = new Rng(3);
  const out: ShotResult[] = [];
  for (let i = 0; i < n; i++) {
    const v = sampleShotVariation(mdl, rng, "pollen");
    out.push(simulateShot(mdl, { element: "pollen", pose, drives: drives.map(cloneDrive), battery: makeBattery(mdl), variation: { ...NO_VARIATION, orientation: v.orientation, framePlay: v.framePlay } }));
  }
  return out;
}
/** Changes a design's POLLEN, keeping its other ball settings (the examples' soft-foam squish). */
const ball = (d: LauncherDesign, b: object) => (d.balls = { ...d.balls, pollen: { ...d.balls?.pollen, ...b } });
const holes = (count: number) => (d: LauncherDesign) => ball(d, { holes: { count, diaMm: 12 } });

describe("ball holes", () => {
  test("circle overlap and the hole pattern", () => {
    expect(circleOverlap(1, 1, 3)).toBe(0);
    expect(circleOverlap(2, 1, 0.5)).toBeCloseTo(Math.PI, 9);
    expect(circleOverlap(1, 1, 0)).toBeCloseTo(Math.PI, 9);
    // two unit circles 1 apart: 2 pi/3 - sqrt(3)/2
    expect(circleOverlap(1, 1, 1)).toBeCloseTo((2 * Math.PI) / 3 - Math.sqrt(3) / 2, 9);
    const h = holePattern({ count: 26, diaMm: 12 })!;
    expect(h.dirs.length).toBe(26);
    for (const d of h.dirs) expect(Math.hypot(...d)).toBeCloseTo(1, 9);
    expect(h.radius).toBeCloseTo(0.006, 9);
    expect(holePattern({ count: 0, diaMm: 12 })).toBeNull();
    expect(ballSpec("pollen").holes).not.toBeNull();
    expect(ballSpec("nectar").holes).not.toBeNull();   // manual 9.8: NECTAR has holes too
  });

  test("a ball turning keeps its orientation in step with its spin", () => {
    const spec = { ...ballSpec("pollen"), cd: 0 };
    // spinning about z at 2 pi rad/s for 0.25 s: a quarter turn
    const w = new BallWorld(spec, [], [], { pos: { x: 0, y: 0, z: 10 }, vel: { x: 0, y: 0, z: 0 }, spin: { x: 0, y: 0, z: 2 * Math.PI } });
    while (w.t < 0.25 - 1e-9) w.step(Math.min(1e-3, 0.25 - w.t));
    const x = rotateByQ(w.ball.orient!, { x: 1, y: 0, z: 0 });
    expect(x.x).toBeCloseTo(0, 2);
    expect(x.y).toBeCloseTo(1, 2);
  });

  test("holes only matter on launcher parts: the HIVE and the match simulator see a plain ball", () => {
    const L = 0.5;
    const plate = (launcher: boolean) => ({ name: "plate", mesh: buildTriMesh([{ positions: [-L, -L, 0, L, -L, 0, L, L, 0, -L, L, 0], indices: [0, 1, 2, 0, 2, 3], material: 0 }]), materials: [material("PETG")], launcher });
    const drop = (launcher: boolean, withHoles: boolean) => {
      const spec = { ...ballSpec("pollen"), ...(withHoles ? {} : { holes: null, hysteresis: 0 }) };
      const w = new BallWorld(spec, [plate(launcher)], [], { pos: { x: 0, y: 0, z: 0.05 }, vel: { x: 0.5, y: 0, z: -2 }, spin: { x: 0, y: 0, z: 0 } });
      while (w.t < 0.1) w.step();
      return w.ball.vel;
    };
    expect(drop(false, true)).toEqual(drop(false, false));
    expect(drop(true, true)).not.toEqual(drop(false, false));
  });

  test("POLLEN's holes spread the shots: each way the ball enters launches differently", () => {
    const plain = shots("example-underhand", holes(0), 8);
    const holed = shots("example-underhand", holes(26), 8);
    const elev = (s: ShotResult[]) => sd(s.map((r) => r.exit!.elevationDeg));
    const yaw = (s: ShotResult[]) => sd(s.map((r) => r.exit!.yawDeg));
    // without holes the orientation is irrelevant (a sphere is a sphere)
    expect(elev(plain)).toBeLessThan(0.05);
    expect(yaw(plain)).toBeLessThan(0.05);
    expect(Math.max(elev(holed), yaw(holed))).toBeGreaterThan(3 * Math.max(elev(plain), yaw(plain), 0.02));
  }, 60_000);
});

describe("compression", () => {
  test("a tighter squeeze slows the flywheel more and spreads the shots more", () => {
    const at = (gapMm: number) => shots("example-underhand", (d) => (d.cad.generate!.gapMm = gapMm), 8);
    const loose = at(64);
    const tight = at(54);
    expect(mean(tight.map((r) => r.wheel.dropPct))).toBeGreaterThan(1.5 * mean(loose.map((r) => r.wheel.dropPct)));
    expect(sd(tight.map((r) => r.exit!.elevationDeg))).toBeGreaterThan(sd(loose.map((r) => r.exit!.elevationDeg)));
    expect(sd(tight.map((r) => r.exit!.speed))).toBeGreaterThan(sd(loose.map((r) => r.exit!.speed)));
  }, 60_000);

  test("rolling hysteresis costs flywheel speed", () => {
    const none = shots("example-underhand", (d) => ball(d, { holes: { count: 0, diaMm: 0 }, hysteresis: 0 }), 1);
    const some = shots("example-underhand", (d) => ball(d, { holes: { count: 0, diaMm: 0 }, hysteresis: 0.12 }), 1);
    expect(some[0]!.wheel.dropPct).toBeGreaterThan(none[0]!.wheel.dropPct);
    expect(some[0]!.exit!.speed).toBeLessThan(none[0]!.exit!.speed);
  }, 60_000);
});

describe("a frame that gives", () => {
  test("rigid by default; a soft frame gives way and twists under the ball, and spreads a dual-element launcher's shots", () => {
    const rigid = shots("example-dual-turret", () => {}, 8);
    const soft = shots("example-dual-turret", (d) => (d.frame = { stiffnessNPerMm: 8 }), 8);
    expect(rigid[0]!.frame).toBeNull();
    expect(mean(soft.map((r) => r.frame!.peakMm))).toBeGreaterThan(1);
    expect(mean(soft.map((r) => r.frame!.peakDeg))).toBeGreaterThan(0.2);
    expect(mean(soft.map((r) => r.peakSqueezeN))).toBeGreaterThan(0);
    expect(sd(soft.map((r) => r.exit!.elevationDeg))).toBeGreaterThan(sd(rigid.map((r) => r.exit!.elevationDeg)));
  }, 120_000);

  test("loose joints: the frame sits differently every shot", () => {
    const ld = loadDesign("example-underhand");
    const design = { ...structuredClone(ld.design), frame: { stiffnessNPerMm: 50, playDeg: 0.5 } };
    const mdl = buildModel({ ...ld, design });
    const rng = new Rng(1);
    const a = sampleShotVariation(mdl, rng, "pollen").framePlay!;
    const b = sampleShotVariation(mdl, rng, "pollen").framePlay!;
    expect(a.rDeg).not.toEqual(b.rDeg);
    expect(a.tMm.every((v) => v === 0)).toBe(true);
  });
});
