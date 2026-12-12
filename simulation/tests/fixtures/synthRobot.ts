/**
 * A synthetic robot and "photos" of it rendered by the camera renderer, for testing the
 * robot-from-photos pipeline against a known shape.
 */
import { boxMesh } from "../../src/vision/scene.ts";
import type { Mesh } from "../../src/vision/render.ts";
import { renderView } from "../../src/robot/preview.ts";
import type { Dimensions, ViewName } from "../../src/robot/photos.ts";

const IN = 0.0254;
const X = { x: 1, y: 0, z: 0 }, Y = { x: 0, y: 1, z: 0 }, Z = { x: 0, y: 0, z: 1 };

/**
 * Boxes [x0, x1, y0, y1, z0, z1] in inches: chassis, a narrower intake at the front, a tower at the
 * back, an arm reaching forward.
 */
export const SYNTH_BOXES: [number, number, number, number, number, number][] = [
  [-8.75, 5, -8.5, 8.5, 0, 4.5], // chassis
  [5, 8.75, -5, 5, 0, 3], // intake
  [-8.75, -2.75, -3, 3, 4.5, 15], // tower
  [-2.75, 2, -1, 1, 9, 11], // beam
  [2, 8.75, -6, 6, 9, 11], // arm
];
export const SYNTH_DIMS: Dimensions = { lengthIn: 17.5, widthIn: 17, heightIn: 15 };

export function synthInside(x: number, y: number, z: number): boolean {
  return SYNTH_BOXES.some(([x0, x1, y0, y1, z0, z1]) => x >= x0 && x <= x1 && y >= y0 && y <= y1 && z >= z0 && z <= z1);
}

export function synthVolume(): number {
  return SYNTH_BOXES.reduce((s, [x0, x1, y0, y1, z0, z1]) => s + (x1 - x0) * (y1 - y0) * (z1 - z0), 0);
}

export function synthMeshes(): Mesh[] {
  return SYNTH_BOXES.map(([x0, x1, y0, y1, z0, z1], i) =>
    boxMesh({ x: ((x0 + x1) / 2) * IN, y: ((y0 + y1) / 2) * IN, z: ((z0 + z1) / 2) * IN }, [X, Y, Z], [((x1 - x0) / 2) * IN, ((y1 - y0) / 2) * IN, ((z1 - z0) / 2) * IN], [0.28, 0.33, 0.35, 0.22, 0.3][i]!),
  );
}

/**
 * A photo from a view: the robot fills about 60% of a 640 x 480 frame on a light, uneven backdrop,
 * with a little noise. Gray, 0..255.
 */
export function synthPhoto(view: ViewName, seed = 1): { pixels: Uint8Array; width: number; height: number } {
  const w = 640, h = 480;
  const pxPerIn = (0.6 * h) / Math.max(SYNTH_DIMS.heightIn, view === "top" ? SYNTH_DIMS.lengthIn : 0);
  const g = renderView(synthMeshes(), view, SYNTH_DIMS, w, h, pxPerIn, 205);
  let s = seed * 2654435761;
  const rnd = () => ((s = (s * 1103515245 + 12345) >>> 0) / 4294967296) - 0.5;
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) out[y * w + x] = Math.max(0, Math.min(255, Math.round(g[y * w + x]! - 25 * (x / w) + 10 * (y / h) + 6 * rnd())));
  return { pixels: out, width: w, height: h };
}
