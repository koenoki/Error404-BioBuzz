/**
 * `bun sim robot-from-photos <spec.yaml> [--out dir]`: robot config + mesh from photos
 * (src/robot/fromPhotos.ts; how to take the photos: doc/simulation/ROBOT-FROM-PHOTOS.md).
 */
import { parseArgs } from "node:util";
import { relative } from "node:path";
import { loadRobotConfig } from "../robot/config.ts";
import { robotFromPhotos } from "../robot/fromPhotos.ts";
import { polyArea } from "../robot/photos.ts";

export async function cmdRobotFromPhotos(args: string[]): Promise<void> {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: { out: { type: "string" } } });
  if (positionals.length !== 1) {
    console.error("usage: bun sim robot-from-photos <spec.yaml> [--out dir]   (doc/simulation/ROBOT-FROM-PHOTOS.md)");
    process.exit(1);
  }
  const r = robotFromPhotos(positionals[0]!, values.out);
  const cfg = loadRobotConfig(r.configPath); // validates the result, including the base config
  const rel = (p: string) => {
    const r = relative(process.cwd(), p);
    return r.startsWith("../..") ? p : r;
  };
  const box = cfg.lengthIn * cfg.widthIn;
  console.log(`${cfg.name}: ${cfg.lengthIn} x ${cfg.widthIn} x ${cfg.heightIn} in`);
  console.log(`  footprint  ${polyArea(r.footprint).toFixed(0)} in^2 (${((100 * polyArea(r.footprint)) / box).toFixed(0)}% of the ${box.toFixed(0)} in^2 box), ${r.footprint.length} corners`);
  console.log(`  collider   ${r.prisms.length} stacked prism(s): ${r.prisms.map((p) => `${p.zLoIn}-${p.zHiIn} in`).join(", ")}`);
  console.log(`  volume     ${r.volumeIn3.toFixed(0)} in^3 (${((100 * r.volumeIn3) / (box * cfg.heightIn)).toFixed(0)}% of the bounding box)`);
  console.log(`  agreement  ${Object.entries(r.agreement).map(([k, v]) => `${k} ${(100 * v!).toFixed(0)}%`).join("  ")}   (carved shape vs each photo's silhouette)`);
  for (const w of r.warnings) console.log(`  warning: ${w}`);
  console.log(`  wrote ${rel(r.configPath)}, ${rel(r.objPath)}`);
  console.log(`  check ${rel(r.previewPath)}: per view, the photo with the silhouette found (white outline) and the carved shape; then a 3D view`);
  console.log(`  use it: bun sim run <OpMode> --robot ${rel(r.configPath)}`);
}
