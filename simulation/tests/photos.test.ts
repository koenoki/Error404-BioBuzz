/** Robot from pictures (R-R3): photo decoding, segmentation, carving, the shape in the simulator. */
import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import RAPIER from "@dimforge/rapier3d-compat";
import { decodeImage, exifOrientation, orient, loadImage } from "../src/vision/image.ts";
import { encodeGrayPng } from "../src/vision/png.ts";
import {
  carve, convexHull2, footprintOf, polyArea, prisms, projector, segment, solidVolume, surfaceMesh, viewAgreement,
  type Silhouette, type ViewName,
} from "../src/robot/photos.ts";
import { robotFromPhotos } from "../src/robot/fromPhotos.ts";
import { loadRobotConfig, validateRobot, type RobotConfig } from "../src/robot/config.ts";
import { Simulation, robotFootprint } from "../src/sim/simulation.ts";
import { defaultScenario } from "../src/sim/scenario.ts";
import { colliderMesh } from "../src/vision/scene.ts";
import { grayToRgb } from "../src/robot/preview.ts";
import { SYNTH_BOXES, SYNTH_DIMS, synthInside, synthPhoto, synthVolume } from "./fixtures/synthRobot.ts";

const STARTER = join(import.meta.dir, "../configs/robots/starter-bot.yaml");
const VIEWS3: ViewName[] = ["top", "front", "left"];

function photoRgb(v: ViewName) {
  const p = synthPhoto(v);
  return grayToRgb(p.pixels, p.width, p.height);
}

function silhouettes(views: ViewName[] = VIEWS3): Partial<Record<ViewName, Silhouette>> {
  const out: Partial<Record<ViewName, Silhouette>> = {};
  for (const v of views) out[v] = segment(photoRgb(v));
  return out;
}

describe("photo decoding", () => {
  test("JPEG (baseline) and PNG decode to RGB", () => {
    const jpg = loadImage(join(import.meta.dir, "fixtures/block.jpg"));
    expect([jpg.width, jpg.height]).toEqual([64, 48]);
    const px = (x: number, y: number) => Array.from(jpg.rgb.subarray(3 * (y * 64 + x), 3 * (y * 64 + x) + 3));
    // the page: #3a7d44 background, a #d03030 block at x 16..40, y 8..40
    const near = (a: number[], b: number[]) => a.every((v, i) => Math.abs(v - b[i]!) < 14);
    expect(near(px(4, 4), [0x3a, 0x7d, 0x44])).toBe(true);
    expect(near(px(28, 24), [0xd0, 0x30, 0x30])).toBe(true);
    const gray = new Uint8Array(12).map((_, i) => i * 20);
    const png = decodeImage(encodeGrayPng(gray, 4, 3));
    expect(png.width).toBe(4);
    expect(png.rgb[3 * 5]).toBe(100);
    expect(png.rgb[3 * 5 + 2]).toBe(100);
    expect(() => decodeImage(new Uint8Array([1, 2, 3, 4]))).toThrow(/cannot decode/);
  });

  test("EXIF orientation is read and applied (phone portrait photos)", () => {
    const jpg = new Uint8Array(readFileSync(join(import.meta.dir, "fixtures/block.jpg")));
    expect(exifOrientation(jpg)).toBe(1);
    // insert an APP1 Exif segment (little endian TIFF, IFD0 with Orientation = 6) after SOI
    const tiff = [0x49, 0x49, 0x2a, 0x00, 8, 0, 0, 0, 1, 0, 0x12, 0x01, 3, 0, 1, 0, 0, 0, 6, 0, 0, 0, 0, 0, 0, 0];
    const body = [0x45, 0x78, 0x69, 0x66, 0, 0, ...tiff];
    const app1 = [0xff, 0xe1, (body.length + 2) >> 8, (body.length + 2) & 255, ...body];
    const withExif = new Uint8Array([...jpg.subarray(0, 2), ...app1, ...jpg.subarray(2)]);
    expect(exifOrientation(withExif)).toBe(6);
    const img = decodeImage(withExif);
    expect([img.width, img.height]).toEqual([48, 64]); // rotated upright
    // orientation 6 = stored rotated 90 deg counter-clockwise: the stored top-left lands top-right
    const src = { width: 2, height: 1, rgb: new Uint8Array([10, 10, 10, 20, 20, 20]) };
    const r6 = orient(src, 6);
    expect([r6.width, r6.height]).toEqual([1, 2]);
    expect([r6.rgb[0], r6.rgb[3]]).toEqual([10, 20]);
    const r3 = orient(src, 3);
    expect([r3.rgb[0], r3.rgb[3]]).toEqual([20, 10]);
  });
});

describe("robot from photos", () => {
  test("segmentation recovers the silhouette on an uneven backdrop", () => {
    for (const v of VIEWS3) {
      const sil = segment(photoRgb(v));
      expect(sil.warnings).toEqual([]);
      // the silhouette's box spans the robot's projected extents (the backdrop is not robot)
      const proj = projector(v, sil, SYNTH_DIMS);
      let both = 0, either = 0;
      for (let y = 0; y < sil.height; y += 2)
        for (let x = 0; x < sil.width; x += 2) {
          // truth: any synthetic box along this pixel's line of sight
          let truth = false;
          for (let s = 0; s <= 40 && !truth; s++) {
            const p = unproject(v, x + 0.5, y + 0.5, s / 40, sil);
            truth = p !== null && synthInside(p.x, p.y, p.z);
          }
          const m = sil.mask[y * sil.width + x] === 1;
          if (m && truth) both++;
          if (m || truth) either++;
        }
      expect(both / either).toBeGreaterThan(0.97);
      void proj;
    }
  });

  test("carving: the visual hull contains the robot and is close to it", () => {
    const sils = silhouettes();
    const vox = carve(sils, SYNTH_DIMS, 0.25);
    const [sx, sy, sz] = vox.step;
    let inside = 0, kept = 0;
    for (let k = 0; k < vox.nz; k++)
      for (let j = 0; j < vox.ny; j++)
        for (let i = 0; i < vox.nx; i++) {
          const x = vox.origin.x + (i + 0.5) * sx, y = vox.origin.y + (j + 0.5) * sy, z = (k + 0.5) * sz;
          // well inside the robot (away from edges, where one pixel of segmentation decides)
          if (!SYNTH_BOXES.some(([x0, x1, y0, y1, z0, z1]) => x > x0 + 0.5 && x < x1 - 0.5 && y > y0 + 0.5 && y < y1 - 0.5 && z > z0 + 0.5 && z < z1 - 0.5)) continue;
          inside++;
          kept += vox.solid[i + vox.nx * (j + vox.ny * k)]!;
        }
    expect(kept / inside).toBeGreaterThan(0.995);
    // only the visual hull's ambiguity adds volume: here, the space beside the beam and in front of
    // the narrow intake that no view can see into (167 + 24 in^3)
    const vol = solidVolume(vox);
    expect(vol).toBeGreaterThan(synthVolume());
    expect(vol).toBeLessThan(synthVolume() + 191 + 60);
    for (const v of VIEWS3) expect(viewAgreement(vox, v, sils[v]!, SYNTH_DIMS)).toBeGreaterThan(0.97);
  });

  test("a mislabelled view is flagged by the silhouette agreement (when views overlap)", () => {
    // the left photo also given as the right one: mirrored, the tower is at the front in one and
    // at the back in the other. (With top + front + one side only, a mirrored side photo can carve
    // a consistent, wrong shape: nothing else sees along that axis. Hence the preview sheet.)
    const sils = silhouettes();
    const wrong = { top: sils.top, front: sils.front, left: sils.left, right: sils.left };
    const vox = carve(wrong, SYNTH_DIMS, 0.5);
    const agree = Object.entries(wrong).map(([v, s]) => viewAgreement(vox, v as ViewName, s!, SYNTH_DIMS));
    expect(Math.min(...agree)).toBeLessThan(0.85);
  });

  test("collider prisms, footprint and mesh", () => {
    const vox = carve(silhouettes(), SYNTH_DIMS, 0.25);
    const parts = prisms(vox);
    expect(parts.length).toBeGreaterThanOrEqual(3);
    expect(parts.length).toBeLessThanOrEqual(6);
    expect(parts[0]!.zLoIn).toBe(0);
    expect(parts.at(-1)!.zHiIn).toBeCloseTo(15, 5);
    for (const p of parts) expect(polyArea(p.polyIn)).toBeGreaterThan(0); // counter-clockwise
    // the footprint: the robot's outline seen from above, the narrow front corners cut off
    const fp = footprintOf(parts);
    const truth = convexHull2(SYNTH_BOXES.flatMap(([x0, x1, y0, y1]) => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]] as [number, number][]));
    expect(Math.abs(polyArea(fp) - polyArea(truth)) / polyArea(truth)).toBeLessThan(0.03);
    expect(polyArea(fp)).toBeLessThan(0.985 * SYNTH_DIMS.lengthIn * SYNTH_DIMS.widthIn);
    // the surface mesh encloses exactly the carved volume (divergence theorem), outward facing
    const mesh = surfaceMesh(vox);
    let vol = 0;
    for (const q of mesh.quads)
      for (const [a, b, c] of [[q[0], q[1], q[2]], [q[0], q[2], q[3]]] as const) {
        const A = mesh.vertices[a]!, B = mesh.vertices[b]!, C = mesh.vertices[c]!;
        vol += (A[0] * (B[1] * C[2] - B[2] * C[1]) - A[1] * (B[0] * C[2] - B[2] * C[0]) + A[2] * (B[0] * C[1] - B[1] * C[0])) / 6;
      }
    expect(vol).toBeCloseTo(solidVolume(vox), 3);
    expect(mesh.quads.length).toBeLessThan(400); // merged, not one quad per voxel face
  });

  test("end to end: spec -> robot config that loads, runs and collides by its shape", async () => {
    const dir = mkdtempSync(join(tmpdir(), "photos-"));
    try {
      for (const v of VIEWS3) {
        const p = synthPhoto(v);
        writeFileSync(join(dir, `${v}.png`), encodeGrayPng(p.pixels, p.width, p.height));
      }
      writeFileSync(join(dir, "robot.yaml"), [
        "name: synth-bot",
        `extends: ${STARTER}`,
        "dimensions: { lengthIn: 17.5, widthIn: 17, heightIn: 15 }",
        "views:",
        ...VIEWS3.map((v) => `  ${v}: { photo: ${v}.png }`),
      ].join("\n"));
      const r = robotFromPhotos(join(dir, "robot.yaml"), join(dir, "out"));
      expect(r.warnings).toEqual([]);
      for (const f of [r.configPath, r.objPath, r.previewPath]) expect(existsSync(f)).toBe(true);
      expect(readFileSync(r.objPath, "utf8")).toMatch(/^# synth-bot/);
      const cfg = loadRobotConfig(r.configPath);
      expect(cfg.drivetrain.wheels.leftFront.name).toBe("left_front_drive"); // from the base config
      expect(cfg.shape!.prisms.length).toBe(r.prisms.length);

      const sim: any = await Simulation.create(cfg, defaultScenario({ alliance: "red", xIn: -60, yIn: -36, heading: 0 }, 1), { record: true });
      try {
        // one collider per prism, spanning the floor to the robot's height
        const body = sim.robotBody as RAPIER.RigidBody;
        expect(body.numColliders()).toBe(cfg.shape!.prisms.length);
        let zLo = Infinity, zHi = -Infinity;
        for (let i = 0; i < body.numColliders(); i++) {
          const col = body.collider(i);
          const mesh = colliderMesh(col, 0.4)!;
          expect(mesh.tris.length).toBeGreaterThan(8);
          for (const t of mesh.tris) for (const p of [t.a, t.b, t.c]) [zLo, zHi] = [Math.min(zLo, p.z), Math.max(zHi, p.z)];
        }
        expect(zLo).toBeCloseTo(0.01, 3); // clearance
        expect(zHi).toBeCloseTo(0.01 + 15 * 0.0254, 3);
        expect(body.mass()).toBeCloseTo(cfg.massKg, 3);
        expect(sim.replay({ opmode: "x", javaClass: "x" }).scene.objects[0].outline.length).toBe(2 * cfg.shape!.footprintIn.length);
        const fp = robotFootprint(cfg, 0, 0, 0);
        expect(fp.length).toBe(cfg.shape!.footprintIn.length);
      } finally {
        sim.free();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);

  test("a shorter shape lets the robot drive closer to the wall than its box would", async () => {
    const base = loadRobotConfig(STARTER);
    const cut: RobotConfig = {
      ...base,
      shape: {
        footprintIn: [[-8.75, -8.5], [3, -8.5], [3, 8.5], [-8.75, 8.5]],
        prisms: [{ zLoIn: 0, zHiIn: base.heightIn, polyIn: [[-8.75, -8.5], [3, -8.5], [3, 8.5], [-8.75, 8.5]] }],
      },
    };
    validateRobot(cut);
    const frontAtWall = async (cfg: RobotConfig) => {
      // facing the red wall, pushed into it
      const sim: any = await Simulation.create(cfg, defaultScenario({ alliance: "red", xIn: -50, yIn: -36, heading: 180 }, 1), { record: false });
      try {
        const body = sim.robotBody as RAPIER.RigidBody;
        for (let i = 0; i < 1000; i++) {
          body.setLinvel({ x: -0.6, y: 0, z: 0 }, true);
          sim.physics.world.step();
        }
        return -72 - body.translation().x / 0.0254; // wall to centre, negative: inches the front reaches
      } finally {
        sim.free();
      }
    };
    const box = await frontAtWall(base);
    const shaped = await frontAtWall(cut);
    expect(-box).toBeCloseTo(8.75, 0);
    expect(-shaped).toBeCloseTo(3, 0);
    expect(() => validateRobot({ ...cut, shape: { ...cut.shape!, footprintIn: [[0, 0], [20, 0], [0, 5]] } })).toThrow(/footprintIn/);
  }, 60_000);
});

/** A point on the line of sight through pixel (u, v) of a view, at depth fraction s across the robot's box. */
function unproject(v: ViewName, u: number, w: number, s: number, sil: Silhouette): { x: number; y: number; z: number } | null {
  const [x0, y0, x1, y1] = sil.box;
  const a = (u - x0) / (x1 - x0), b = (w - y0) / (y1 - y0); // 0..1 across the box: right, down
  if (a < 0 || a > 1 || b < 0 || b > 1) return null;
  const L = SYNTH_DIMS.lengthIn, W = SYNTH_DIMS.widthIn, H = SYNTH_DIMS.heightIn;
  switch (v) {
    case "top":
      return { x: L / 2 - b * L, y: W / 2 - a * W, z: H - s * H };
    case "front":
      return { x: L / 2 - s * L, y: -W / 2 + a * W, z: H - b * H };
    case "left":
      return { x: L / 2 - a * L, y: W / 2 - s * W, z: H - b * H };
    default:
      return null;
  }
}
