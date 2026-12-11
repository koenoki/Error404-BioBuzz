/**
 * BIOBUZZ AprilTags (36h11, 3.25 in), four per cell underside (Competition Manual 9.9):
 * 30-33 red far cell, 34-37 red audience cell, 38-41 blue audience cell, 42-45 blue far cell.
 * `order` lists tags from -X to +X as in the manual's top view (Fig 9-17).
 */
import type { Alliance, CellSide } from "./spec.ts";

export interface TagInfo {
  id: number;
  alliance: Alliance;
  side: CellSide;
  order: number;
  cluster: string;
  name: string;
}

const clusters: { alliance: Alliance; side: CellSide; ids: number[]; name: string }[] = [
  { alliance: "red", side: "far", ids: [33, 32, 31, 30], name: "RedFarCell" },
  { alliance: "red", side: "audience", ids: [34, 35, 36, 37], name: "RedAudienceCell" },
  { alliance: "blue", side: "audience", ids: [38, 39, 40, 41], name: "BlueAudienceCell" },
  { alliance: "blue", side: "far", ids: [45, 44, 43, 42], name: "BlueFarCell" },
];

export const TAGS: TagInfo[] = clusters.flatMap((c) =>
  c.ids.map((id, order) => ({ id, alliance: c.alliance, side: c.side, order, cluster: c.name, name: `${c.name}Tag${id}` })),
);
