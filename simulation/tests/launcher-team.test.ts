/**
 * The team's launchers (configs/launchers/pollen-v1, pollen-roller-v1, pollen-nectar-v1, from the
 * Onshape 3MF exports): their geometry read from the CAD, geared counter-rollers, the gap the ball
 * is squeezed through, firing as the robot code fires, and the speed recommendation.
 */
import { describe, expect, test } from "bun:test";
import { loadDesign, type LoadedDesign } from "../src/launcher/design.ts";
import { buildModel, type LauncherModel } from "../src/launcher/model.ts";
import { gapProfile } from "../src/launcher/gap.ts";
import { recommend, mergeSpeeds } from "../src/launcher/report.ts";
import { cloneDrive, makeBattery, makeDrives, NO_VARIATION, simulateShot, spinUp, tpsOf, wheelOmega, type ShotResult } from "../src/launcher/shot.ts";
import type { SpeedResult } from "../src/launcher/sweep.ts";
import type { BallKind } from "../src/physics/ball.ts";

const models = new Map<string, LauncherModel>();
const model = (name: string): LauncherModel => {
  if (!models.has(name)) models.set(name, buildModel(name));
  return models.get(name)!;
};
const variant = (name: string, edit: (d: LoadedDesign["design"]) => void): LauncherModel => {
  const l = structuredClone(loadDesign(name));
  edit(l.design);
  return buildModel(l);
};
const shot = (mdl: LauncherModel, element: BallKind = "pollen", tps = 1300): ShotResult => {
  const b = makeBattery(mdl);
  const d = makeDrives(mdl, tps);
  spinUp(d, b);
  return simulateShot(mdl, { element, pose: { x: 0, y: 0, h: 0, alliance: "red" }, drives: d.map(cloneDrive), battery: b, variation: NO_VARIATION, noHive: true });
};

describe("the team's launchers: geometry from the CAD", () => {
  test("the gaps are those measured in the CAD, for a 72 mm POLLEN", () => {
    const v1 = gapProfile(model("pollen-v1"), "pollen");
    expect(v1.ballDiaMm).toBeCloseTo(72, 0);
    expect(v1.wheelDiaMm).toBeCloseTo(96, 0);
    expect(v1.minGapMm!).toBeCloseTo(71.4, 0); // back wall radius 119.4 mm
    expect(v1.rollerGapMm).toBeNull();
    const roller = gapProfile(model("pollen-roller-v1"), "pollen");
    expect(roller.minGapMm!).toBeLessThan(70.0); // 70 mm at the wall, the rollers 0.5 mm proud of it
    expect(roller.rollerSqueezeMm!).toBeCloseTo(2.5, 0);
    // the pinch runs along the back wall, behind the wheel and above it
    expect(v1.pinchDeg![0]).toBeGreaterThan(55);
    expect(v1.pinchDeg![1]).toBeLessThan(130);
  });

  test("PollenNectarLauncherV1's sliding back wall squeezes NECTAR as much as POLLEN", () => {
    const pn = model("pollen-nectar-v1");
    const p = gapProfile(pn, "pollen");
    const n = gapProfile(pn, "nectar");
    expect(p.squeezeMm!).toBeCloseTo(2, 0);
    expect(n.squeezeMm!).toBeCloseTo(p.squeezeMm!, 0);
    expect(n.minGapMm! - p.minGapMm!).toBeGreaterThan(18);
  });

  test("the counter-rollers are geared to the flywheel: they turn with it, the facing surfaces moving the same way", () => {
    const mdl = model("pollen-roller-v1");
    const counter = mdl.wheels.find((w) => w.name === "counter")!;
    expect(counter.link?.to).toBe("main");
    expect(Math.abs(counter.link!.k)).toBeCloseTo(0.5);
    expect(counter.cylinders.length).toBe(2);
    expect(counter.cylinders[0]!.radius * 2000).toBeCloseTo(22.4, 1);
    const drives = makeDrives(mdl, 1300);
    expect(drives.length).toBe(1); // one motor: the rollers ride on the flywheel's
    expect(drives[0]!.linked[0]!.w).toBe(counter);
    // the rollers add their inertia (through the ratio squared) to the flywheel's: it spins up more slowly
    const b1 = makeBattery(mdl);
    const withRollers = spinUp(makeDrives(mdl, 1300), b1);
    const plain = variant("pollen-roller-v1", (d) => {
      delete d.wheels!.counter;
      d.parts = d.parts.filter((p) => !p.match.startsWith("Roller"));
      d.cad.extraParts = [];
    });
    const without = spinUp(makeDrives(plain, 1300), makeBattery(plain));
    expect(withRollers).toBeGreaterThanOrEqual(without);
  });

  test("a faster counter-roller takes backspin off the ball", () => {
    const slow = shot(model("pollen-roller-v1"));
    const fast = shot(variant("pollen-roller-v1", (d) => (d.wheels!.counter!.ratio = 4)));
    expect(slow.exit).not.toBeNull();
    expect(fast.exit).not.toBeNull();
    expect(Math.abs(fast.exit!.backspinRpm)).toBeLessThan(Math.abs(slow.exit!.backspinRpm) * 0.6);
  });
});

describe("the team's launchers: shooting", () => {
  for (const [name, element] of [["pollen-v1", "pollen"], ["pollen-roller-v1", "pollen"], ["pollen-nectar-v1", "pollen"], ["pollen-nectar-v1", "nectar"]] as const) {
    test(`${name} launches ${element} up and forward, with backspin, slowing the flywheel`, () => {
      const r = shot(model(name), element);
      expect(r.exit).not.toBeNull();
      expect(r.exit!.speed).toBeGreaterThan(3);
      expect(r.exit!.speed).toBeLessThan(10);
      expect(r.exit!.elevationDeg).toBeGreaterThan(45);
      expect(r.exit!.elevationDeg).toBeLessThan(80);
      expect(Math.abs(r.exit!.yawDeg)).toBeLessThan(5);
      expect(r.exit!.backspinRpm).toBeGreaterThan(300);
      expect(r.wheel.dropPct).toBeGreaterThan(2);
      expect(r.wheel.recoverS).not.toBeNull();
    });
  }

  test("the team's PIDF holds the flywheel a little above 1300 and settles (spin-up ends)", () => {
    const mdl = model("pollen-v1");
    const d = makeDrives(mdl, 1300);
    const t = spinUp(d, makeBattery(mdl));
    expect(t).toBeLessThan(4);
    expect(tpsOf(d[0]!)).toBeGreaterThan(1290);
    expect(tpsOf(d[0]!)).toBeLessThan(1350);
    expect(Math.abs(wheelOmega(d[0]!))).toBeGreaterThan(0);
  });
});

describe("the speed recommendation", () => {
  const sp = (tps: number, hits: number, n = 20): SpeedResult => ({ tps, hits, n, rate: hits / n, ci: [0, 1] }) as unknown as SpeedResult;

  test("prefers the middle of a plateau to a lone peak", () => {
    const speeds = [sp(1000, 2), sp(1050, 15), sp(1100, 16), sp(1150, 15), sp(1200, 3), sp(1250, 18), sp(1300, 2)];
    const r = recommend(speeds, 60)!;
    expect(r.tps).toBe(1100);
    expect(r.band).toEqual([1050, 1150]);
  });

  test("no hits anywhere: no recommendation", () => {
    expect(recommend([sp(1000, 0), sp(1100, 0)])).toBeNull();
    expect(recommend([])).toBeNull();
  });

  test("merging keeps the speed with more shots", () => {
    const m = mergeSpeeds([sp(1000, 5, 20), sp(1050, 5, 20)], [sp(1050, 30, 60), sp(1060, 1, 60)]);
    expect(m.map((s) => s.tps)).toEqual([1000, 1050, 1060]);
    expect(m[1]!.n).toBe(60);
  });
});
