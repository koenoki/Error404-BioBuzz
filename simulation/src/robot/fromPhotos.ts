/**
 * `sim robot-from-photos`: reads a photo spec, builds the shape (photos.ts) and writes a robot
 * config that extends the base config with the measured size and the shape, the OBJ mesh and a
 * preview sheet.
 *
 * Spec (YAML, paths relative to it):
 *   name: our-robot
 *   extends: ../starter-bot.yaml        # hardware map, drivetrain, mechanisms...
 *   dimensions: { lengthIn: 17.6, widthIn: 16.9, heightIn: 14.2 }   # tape measure, overall
 *   views:                              # at least two; top + front + left is a good set
 *     top:   { photo: top.jpg }
 *     front: { photo: front.jpg, crop: [400, 300, 3600, 2900] }   # optional crop, pixels
 *     left:  { photo: left.jpg, mask: left-mask.png }             # optional hand-made mask
 *   background: "#2a7d3c"               # optional; default: learned from each photo's border
 *   voxelIn: 0.25                       # optional carving resolution
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { crop, downscale, loadImage, type RgbImage } from "../vision/image.ts";
import { encodeGrayPng } from "../vision/png.ts";
import {
  VIEWS, carve, footprintOf, maskFromImage, polyArea, prisms, segment, solidVolume, surfaceMesh, toObj, viewAgreement,
  type Dimensions, type Prism, type Silhouette, type ViewName,
} from "./photos.ts";
import { previewSheet, renderMesh, renderView, type SheetRow } from "./preview.ts";

export interface PhotoView {
  photo: string;
  crop?: [number, number, number, number];
  mask?: string;
  background?: string;
  threshold?: number;
}

export interface PhotoSpec {
  name: string;
  extends: string;
  dimensions: Dimensions;
  views: Partial<Record<ViewName, PhotoView>>;
  background?: string;
  threshold?: number;
  voxelIn?: number;
}

export interface FromPhotosResult {
  configPath: string;
  objPath: string;
  previewPath: string;
  prisms: Prism[];
  footprint: [number, number][];
  volumeIn3: number;
  agreement: Partial<Record<ViewName, number>>;
  warnings: string[];
}

const MAX_SIDE = 900; // segmentation resolution (pixels, longer side)

export function loadPhotoSpec(path: string): PhotoSpec {
  const s = Bun.YAML.parse(readFileSync(path, "utf8")) as PhotoSpec;
  const err = (m: string) => {
    throw new Error(`${path}: ${m}`);
  };
  if (!s?.name || !/^[\w.-]+$/.test(s.name)) err("name: letters, digits, '-', '_' or '.'");
  if (!s.extends) err("extends: the base robot config (hardware map etc.)");
  for (const k of ["lengthIn", "widthIn", "heightIn"] as const) if (!(s.dimensions?.[k]! > 0)) err(`dimensions.${k}: a positive number (inches)`);
  const names = Object.keys(s.views ?? {});
  for (const n of names) if (!(n in VIEWS)) err(`views.${n}: unknown view (top, front, back, left, right)`);
  if (names.length < 2) err("views: at least two (top + front + left recommended)");
  for (const [n, v] of Object.entries(s.views)) if (!v?.photo && !v?.mask) err(`views.${n}: give photo (and optionally mask)`);
  return s;
}

export function robotFromPhotos(specPath: string, outDir?: string): FromPhotosResult {
  const spec = loadPhotoSpec(specPath);
  const dir = dirname(resolve(specPath));
  const out = resolve(outDir ?? dir);
  mkdirSync(out, { recursive: true });
  const warnings: string[] = [];
  const sils: Partial<Record<ViewName, Silhouette>> = {};
  const photos: Partial<Record<ViewName, RgbImage>> = {};
  for (const [name, v] of Object.entries(spec.views) as [ViewName, PhotoView][]) {
    const prep = (file: string) => {
      let img = loadImage(join(dir, file));
      if (v.crop) img = crop(img, v.crop);
      return downscale(img, MAX_SIDE);
    };
    const photo = prep(v.photo ?? v.mask!);
    photos[name] = photo;
    const sil = v.mask ? maskFromImage(prep(v.mask)) : segment(photo, { background: v.background ?? spec.background, threshold: v.threshold ?? spec.threshold });
    if (sil.width !== photo.width || sil.height !== photo.height) throw new Error(`views.${name}: the mask must be the same size as the photo`);
    sils[name] = sil;
    for (const w of sil.warnings) warnings.push(`${name}: ${w}`);
  }
  if (!sils.top) warnings.push("no top view: the footprint comes from the side views only (corners are assumed square)");
  const d = spec.dimensions;
  const vox = carve(sils, d, spec.voxelIn ?? 0.25);
  const volumeIn3 = solidVolume(vox);
  if (volumeIn3 < 0.05 * d.lengthIn * d.widthIn * d.heightIn) warnings.push("the carved shape is nearly empty: the views disagree (check each view's direction)");
  const agreement: Partial<Record<ViewName, number>> = {};
  for (const [name, sil] of Object.entries(sils) as [ViewName, Silhouette][]) {
    agreement[name] = viewAgreement(vox, name, sil, d);
    if (agreement[name]! < 0.85) warnings.push(`${name}: the shape matches this photo's silhouette poorly (${(100 * agreement[name]!).toFixed(0)}%): wrong direction, mirrored, or a bad segmentation (see the preview)`);
  }
  const parts = prisms(vox);
  const footprint = footprintOf(parts);
  const surface = surfaceMesh(vox);

  // files
  const objPath = join(out, `${spec.name}.obj`);
  writeFileSync(objPath, toObj(surface, spec.name));
  const configPath = join(out, `${spec.name}.yaml`);
  const base = resolve(dir, spec.extends);
  const rel = relative(out, base);
  const ext = rel.startsWith("../../../") ? base : rel;
  writeFileSync(configPath, configYaml(spec, ext, parts, footprint, basename(objPath), volumeIn3, agreement));
  // preview
  const mesh = renderMesh(surface);
  const rows: SheetRow[] = [];
  const S = 240;
  const pxPerIn = (S * 0.9) / Math.max(d.lengthIn, d.widthIn, d.heightIn);
  for (const name of Object.keys(sils) as ViewName[])
    rows.push({ label: name, photo: photos[name]!, sil: sils[name]!, shape: renderView([mesh], name, d, S, S, pxPerIn, 30), shapeW: S, shapeH: S });
  const iso = renderView([mesh], "iso", d, S, S, pxPerIn * 0.8, 30);
  const sheet = previewSheet(rows, iso, S, S, S);
  const previewPath = join(out, `${spec.name}-preview.png`);
  writeFileSync(previewPath, encodeGrayPng(sheet.pixels, sheet.width, sheet.height));
  return { configPath, objPath, previewPath, prisms: parts, footprint, volumeIn3, agreement, warnings };
}

function configYaml(spec: PhotoSpec, ext: string, parts: Prism[], fp: [number, number][], obj: string, vol: number, agree: Partial<Record<ViewName, number>>): string {
  const d = spec.dimensions;
  const pts = (p: [number, number][]) => `[${p.map(([x, y]) => `[${x}, ${y}]`).join(", ")}]`;
  const lines = [
    `# Generated by \`bun sim robot-from-photos\` from ${Object.values(spec.views).map((v) => v!.photo ?? v!.mask).join(", ")}.`,
    `# Shape volume ${vol.toFixed(0)} in^3 (${((100 * vol) / (d.lengthIn * d.widthIn * d.heightIn)).toFixed(0)}% of the bounding box);`,
    `# silhouette agreement ${Object.entries(agree).map(([k, v]) => `${k} ${(100 * v!).toFixed(0)}%`).join(", ")}.`,
    `# Regenerate rather than edit the shape by hand; everything else comes from the base config.`,
    `name: ${spec.name}`,
    `extends: ${ext}`,
    `lengthIn: ${d.lengthIn}`,
    `widthIn: ${d.widthIn}`,
    `heightIn: ${d.heightIn}`,
    `shape:`,
    `  # footprint outline seen from above (inches, +x forward, +y left): rules checks and viewers`,
    `  footprintIn: ${pts(fp)}`,
    `  # stacked convex prisms: the physics collider`,
    `  prisms:`,
    ...parts.map((p) => `    - { zLoIn: ${p.zLoIn}, zHiIn: ${p.zHiIn}, polyIn: ${pts(p.polyIn)} }`),
    `  meshObj: ${obj}`,
  ];
  return lines.join("\n") + "\n";
}
