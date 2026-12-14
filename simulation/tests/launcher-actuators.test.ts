/**
 * Launcher actuators the CAD leaves out (src/launcher/actuators.ts): servos that move parts (a
 * back wall set per element), a turret, aiming from around the HIVE (src/launcher/aim.ts) and the
 * angle study (src/launcher/angles.ts).
 */
import { describe, expect, test } from "bun:test";
import { SERVOS, servoSpec, servoTravelS } from "../src/physics/servo.ts";
import { loadDesign, validate, type LoadedDesign } from "../src/launcher/design.ts";
import { buildModel, type LauncherModel } from "../src/launcher/model.ts";
import { servoBodies, servoPosition, switchTimeS, turretFrame } from "../src/launcher/actuators.ts";
import { bearingSpot, exitLine, resolvePose } from "../src/launcher/aim.ts";
import { angles } from "../src/launcher/angles.ts";
import { cloneDrive, makeBattery, makeDrive, NO_VARIATION, simulateShot, spinUp, type ShotResult } from "../src/launcher/shot.ts";
import type { BallKind } from "../src/physics/ball.ts";

const DUAL = "example-dual-turret";
const variant = (edit: (d: LoadedDesign["design"]) => void): LoadedDesign => {
  const l = loadDesign(DUAL);
  const c = structuredClone(l);
  edit(c.design);
  validate(c.design, c.path);
  return c;
};
const shot = (mdl: LauncherModel, element: BallKind, turretDeg = 0, tps = 1300): ShotResult => {
  const b = makeBattery(mdl);
  const d = mdl.wheels.map((w) => makeDrive(w, tps));
  spinUp(d, b);
  return simulateShot(mdl, { element, pose: { x: 0, y: 0, h: 0, alliance: "red", turretDeg }, drives: d.map(cloneDrive), battery: b, variation: NO_VARIATION, noHive: true });
};

describe("servos", () => {
  test("library, custom specs and travel time", () => {
    expect(servoSpec("goBILDA 2000 Torque")).toBe(SERVOS["goBILDA 2000 Torque"]!);
    expect(() => servoSpec("no such servo")).toThrow(/unknown servo/);
    expect(servoSpec({ rangeDeg: 180, secPer60: 0.1, stallNm: 1 }).name).toBe("custom");
    expect(() => servoSpec({ rangeDeg: 0, secPer60: 0.1, stallNm: 1 })).toThrow();
    // half the range of a 300 deg servo at 0.2 s / 60 deg: 150 deg -> 0.5 s
    expect(servoTravelS(servoSpec("goBILDA 2000 Torque"), 0.25, 0.75)).toBeCloseTo(0.5, 9);
  });

  test("a design is checked: servo, parts, motion, positions, turret limits", () => {
    const bad = (edit: (d: LoadedDesign["design"]) => void, msg: RegExp) => expect(() => variant(edit)).toThrow(msg);
    bad((d) => (d.servos!.backwall!.servo = "nope"), /unknown servo/);
    bad((d) => (d.servos!.backwall!.parts = []), /parts/);
    bad((d) => (d.servos!.backwall!.rotate = { axis: [0, 1, 0], pivotMm: [0, 0, 0] }), /rotate .* or translate/);
    bad((d) => (d.servos!.backwall!.positions = { pollen: 1.5 }), /0-1/);
    bad((d) => (d.servos!.backwall!.positions = { purple: 0.5 } as never), /not one of/);
    bad((d) => (d.turret!.limitsDeg = [-100, 100]), /reaches only/);
    bad((d) => (d.turret!.pivotMm = [1] as never), /pivotMm/);
  });

  test("each element gets its back wall setting: the hood slides by the rack's travel", () => {
    const mdl = buildModel(DUAL);
    const sv = mdl.servos[0]!;
    expect(servoPosition(sv, "pollen")).toBe(0.3);
    expect(servoPosition(sv, "nectar")).toBe(0.77);
    expect(servoPosition(sv, "nectar", { backwall: 0.5 })).toBe(0.5);
    const p = servoBodies(mdl, "pollen")[0]!.body.mesh.bounds;
    const n = servoBodies(mdl, "nectar")[0]!.body.mesh.bounds;
    // 0.47 x 300 deg x 0.12 mm = 16.92 mm along (-1, 0, -0.15) normalized
    const d = 16.92e-3 / Math.hypot(1, 0.15);
    expect(n.min[0]! - p.min[0]!).toBeCloseTo(-d, 5);
    expect(n.min[2]! - p.min[2]!).toBeCloseTo(-0.15 * d, 5);
    expect(n.min[1]! - p.min[1]!).toBeCloseTo(0, 9);
    // the moved parts are not in the static mesh
    expect(mdl.parts.filter((x) => x.servo === "backwall").map((x) => x.name).sort()).toEqual(["Hood", "Lead-in"]);
    expect(switchTimeS(mdl, "pollen", "nectar")).toBeCloseTo(((0.47 * 300) / 60) * 0.2, 9);
  });

  test("both elements leave the launcher, and the ball's load on the servo is reported", () => {
    const mdl = buildModel(DUAL);
    for (const e of ["pollen", "nectar"] as const) {
      const r = shot(mdl, e);
      expect(r.exit).not.toBeNull();
      expect(r.exit!.pos.z / 0.0254).toBeGreaterThan(9);
      expect(r.exit!.pos.z / 0.0254).toBeLessThan(16);
      expect(r.servoLoads.length).toBe(1);
      expect(r.servoLoads[0]!.peakNm).toBeGreaterThan(0.01);
      expect(r.servoLoads[0]!.stallNm).toBeCloseTo(servoSpec("goBILDA 2000 Torque").stallNm, 9);
    }
    // NECTAR with the wall left at the POLLEN setting is squeezed much harder
    const b = makeBattery(mdl);
    const d = mdl.wheels.map((w) => makeDrive(w, 1300));
    spinUp(d, b);
    const tight = simulateShot(mdl, { element: "nectar", pose: { x: 0, y: 0, h: 0, alliance: "red" }, drives: d.map(cloneDrive), battery: b, variation: NO_VARIATION, noHive: true, servoPositions: { backwall: 0.3 } });
    expect(tight.peakSqueezeN).toBeGreaterThan(shot(mdl, "nectar").peakSqueezeN * 1.3);
  }, 60_000);
});

describe("turret", () => {
  test("turning it turns the exit line rigidly about its axis (the feed turns with it)", () => {
    const mdl = buildModel(DUAL);
    const a = exitLine(mdl, "pollen", 1300, 0);
    const b = exitLine(mdl, "pollen", 1300, 25);
    expect(((b.yaw - a.yaw) * 180) / Math.PI).toBeCloseTo(25, 1);
    const tf = turretFrame(mdl, 25);
    const q = tf.toRobot({ x: a.x, y: a.y, z: 0 });
    expect(Math.hypot(q.x - b.x, q.y - b.y)).toBeLessThan(0.002);
    // turret frame round trip
    const p = { x: 0.3, y: -0.1, z: 0.2 };
    const back = tf.toRobot(tf.toTurret(p));
    expect(Math.hypot(back.x - p.x, back.y - p.y, back.z - p.z)).toBeLessThan(1e-12);
  }, 60_000);

  test("a turret that carries the feed shoots the same at any angle; a fixed feed meets it at an angle", () => {
    const side = (r: ShotResult) => Math.hypot(r.exit!.sidespinRpm, r.exit!.rifleRpm);
    const rel = (r: ShotResult) => r.exit!.yawDeg - r.turretDeg;
    const carried = buildModel(DUAL);
    const c0 = shot(carried, "pollen", 0);
    const c30 = shot(carried, "pollen", 30);
    expect(c30.exit!.speed).toBeCloseTo(c0.exit!.speed, 6);
    expect(rel(c30)).toBeCloseTo(rel(c0), 4);
    expect(c30.exit!.backspinRpm).toBeCloseTo(c0.exit!.backspinRpm, 2);
    // fixed: the side plates turn the ball into the lane: a little slower, off line, with rifle spin
    const fixed = buildModel(variant((d) => (d.turret!.feedTurns = false)));
    const f0 = shot(fixed, "pollen", 0);
    const f30 = shot(fixed, "pollen", 30);
    expect(f30.exit).not.toBeNull();
    expect(side(f30)).toBeGreaterThan(side(f0) + 20);
    expect(Math.abs(rel(f30) - rel(f0))).toBeGreaterThan(1);
    expect(f30.exit!.speed).toBeLessThan(f0.exit!.speed);
  }, 60_000);
});

describe("aiming from around the HIVE", () => {
  const mdl = buildModel(DUAL);
  const missOf = (pose: ReturnType<typeof resolvePose>, line: ReturnType<typeof exitLine>, tx: number, ty: number) => {
    const c = Math.cos(pose.h), s = Math.sin(pose.h);
    const ex = pose.x + c * line.x - s * line.y, ey = pose.y + s * line.x + c * line.y;
    const dx = Math.cos(pose.h + line.yaw), dy = Math.sin(pose.h + line.yaw);
    return { miss: dx * (ty - ey) - dy * (tx - ex), ahead: dx * (tx - ex) + dy * (ty - ey) };
  };

  test("turning the robot: the exit line passes through the opening's centre", () => {
    for (const bearingDeg of [-45, 0, 30]) {
      const pl = { alliance: "red" as const, distanceIn: 60, bearingDeg, turnWith: "robot" as const };
      const pose = resolvePose(mdl, pl, "pollen", 1300);
      const spot = bearingSpot(pl);
      expect(pose.turretDeg).toBe(0);
      const m = missOf(pose, exitLine(mdl, "pollen", 1300, 0), spot.tx, spot.ty);
      expect(Math.abs(m.miss)).toBeLessThan(1e-6);
      expect(m.ahead).toBeGreaterThan(1);
    }
  }, 60_000);

  test("turning the turret: the robot stays squared to the HIVE and the turret takes the angle", () => {
    const pl = { alliance: "red" as const, distanceIn: 60, bearingDeg: 30, turnWith: "turret" as const };
    const pose = resolvePose(mdl, pl, "pollen", 1300);
    const spot = bearingSpot(pl);
    expect(pose.h).toBeCloseTo(spot.squared, 9);
    // from 30 deg to the left the turret turns right (clockwise): about -30 deg
    expect(pose.turretDeg!).toBeLessThan(-25);
    expect(pose.turretDeg!).toBeGreaterThan(-35);
    const m = missOf(pose, exitLine(mdl, "pollen", 1300, pose.turretDeg!), spot.tx, spot.ty);
    expect(Math.abs(m.miss)).toBeLessThan(0.002);
  }, 60_000);

  test("beyond the turret's limits it says so", () => {
    const narrow = buildModel(variant((d) => (d.turret!.limitsDeg = [-10, 10])));
    expect(() => resolvePose(narrow, { alliance: "red", distanceIn: 60, bearingDeg: 45, turnWith: "turret" }, "pollen", 1300)).toThrow(/turret cannot aim/);
    const noTurret = buildModel("example-hood");
    expect(() => resolvePose(noTurret, { alliance: "red", distanceIn: 60, bearingDeg: 10, turnWith: "turret" }, "pollen", 1300)).toThrow(/no turret/);
  }, 60_000);

  test("the angle study: rows for each bearing and aim, outcomes add up, a row it cannot aim is marked", async () => {
    const loaded = variant((d) => (d.turret!.limitsDeg = [-20, 20]));
    const r = await angles(loaded, { element: "pollen", alliance: "red", distanceIn: 60, bearings: [0, 40], turnWith: ["robot", "turret"], speeds: [1300], n: 4, seed: 2, workers: 2 });
    expect(r.rows.length).toBe(4);
    const blocked = r.rows.find((x) => x.turnWith === "turret" && x.bearingDeg === 40)!;
    expect(blocked.ok).toBe(false);
    expect(blocked.error).toMatch(/turret cannot aim/);
    for (const row of r.rows.filter((x) => x.ok)) {
      expect(Object.values(row.outcomes!).reduce((a, b) => a + b, 0)).toBe(4);
      expect(row.rates.length).toBe(1);
      expect(row.exit!.backspinRpm.mean).toBeGreaterThan(0); // a hood: backspin
    }
    expect(r.difference.find((d) => d.bearingDeg === 40)!.points).toBeNull();
    expect(r.difference.find((d) => d.bearingDeg === 0)!.points).not.toBeNull();
  }, 240_000);
});
