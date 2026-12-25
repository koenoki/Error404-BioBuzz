/**
 * BIOBUZZ field constants and geometry.
 *
 * Sources: Competition Manual (TU02) Sections 9-10 and the Event Field Setup Guide v1.0, via the
 * MIT-licensed camels-hump-coders/biobuzz-digital-twin (src/field/fieldSpec.ts, hive.ts), whose
 * numbers we reuse with attribution. Positions marked "estimated" are not given in the manual and
 * should be checked against the official field CAD (the CAD is authoritative, +/- 1 in).
 *
 * Field frame (used everywhere in the simulator): origin at the field centre on the tile surface,
 * +X toward the blue alliance wall (right, seen from the audience), +Y away from the audience,
 * +Z up. Metres internally; the constants below are in inches as in the manual.
 */

export const IN = 0.0254;
export const m = (inches: number): number => inches * IN;
export const deg = (d: number): number => (d * Math.PI) / 180;

export type Alliance = "red" | "blue";
/** Cell at the audience end (y < 0) or the far "scoring" end (y > 0) of a hive. */
export type CellSide = "audience" | "far";

export const FIELD = {
  sizeIn: 144,
  halfIn: 72,
  tileIn: 24,
  wallHeightIn: 12,
  wallThicknessIn: 1.0,
} as const;

export const HIVE = {
  /** Frame base width along X and depth along Y. */
  frameWidthIn: 49.46,
  frameDepthIn: 38.95,
  pivotHeightIn: 43.95,
  /** Pivot centre x = -/+ hiveSpacing/2 for red/blue. */
  hiveSpacingIn: 25.5,
  armLengthIn: 42.91,
  cellDepthIn: 12.04,
  tiltDeg: 30,
  openingWidthIn: 20,
  openingHeightIn: 14,
  openingShoulderIn: 7.61,
  upOpeningBottomIn: 53.5,
  lowestPointIn: 30.6,
  /** Frame leg tube size (estimated). */
  legTubeIn: 1.5,
  /**
   * Nominal tip model (src/field/tip.ts): a cell holds 192 g set in gently, and a POLLEN landing
   * at 2 m/s adds 2 g for the moment it lands (a launched one, at 4.6 m/s, about 10.6 g). It passes
   * FIRST's field check (7 POLLEN placed: no tip, an 8th tossed: tip; 3 NECTAR + 2 POLLEN placed:
   * no tip, a 3rd POLLEN tossed: tip) and the team's observation that no cell tips before the 8th
   * POLLEN. Picked near the middle of the HIVEs that pass; scenario sets draw from all of them.
   */
  tipMassKg: 0.192,
  tipKickKg: 0.002,
  /** Time for a tip to complete (damper contacts frame), s (estimated from match video). */
  tipDurationS: 1.1,
} as const;

/** Perpendicular offset (in) of the cell floor plane below the pivot axis, fitted so the up-cell opening bottom is at 53.5 in. */
export function cellFloorOffsetIn(): number {
  const tilt = deg(HIVE.tiltDeg);
  const h = HIVE.pivotHeightIn + (HIVE.armLengthIn / 2) * Math.sin(tilt);
  return (h - HIVE.upOpeningBottomIn) / Math.cos(tilt);
}

export const FLOWER = {
  topOpeningDiaIn: 4.0,
  topHeightIn: 21.5,
  /**
   * Manual 9.7: a lower ring (0.4 in) on the TILES with a hole the bottom POLLEN sits in, then the
   * Retrieval Opening (3.55 in tall), where ROBOTS take POLLEN (not NECTAR, G418.B) out of the
   * bottom, then the middle ring. 10.5.2: an element scores while at least partly between the
   * middle ring and the top ring. Ring thickness is not given: the middle ring's bottom is taken
   * at 0.4 + 3.55 in (estimate).
   */
  lowerRingIn: 0.4,
  retrievalOpeningIn: 3.55,
  /** Backstop on top of the top ring (guides elements in). */
  backstopIn: 1.25,
  /** Outer radius of the flower's footprint for collisions (estimated from Fig 9-12). */
  footprintRadiusIn: 3.6,
  /** Distance from the wall's inner face to the flower axis (estimated). */
  axisFromWallIn: 3.6,
  /** Seam each flower sits on (field frame, inches). */
  positions: [
    { wall: "far", x: -24, y: 72, side: "red" as Alliance },
    { wall: "blue", x: 72, y: 24, side: "blue" as Alliance },
    { wall: "audience", x: 24, y: -72, side: "blue" as Alliance },
    { wall: "red", x: -72, y: -24, side: "red" as Alliance },
  ],
} as const;

/** Flower axis position (inches). */
export function flowerAxis(i: number): { x: number; y: number } {
  const f = FLOWER.positions[i]!;
  const d = FLOWER.axisFromWallIn;
  if (f.wall === "far") return { x: f.x, y: f.y - d };
  if (f.wall === "audience") return { x: f.x, y: f.y + d };
  if (f.wall === "blue") return { x: f.x - d, y: f.y };
  return { x: f.x + d, y: f.y };
}

/** Unit vector (field frame) from a FLOWER's axis toward the wall it stands against. */
export function flowerWallDir(i: number): { x: number; y: number } {
  const w = FLOWER.positions[i]!.wall;
  return w === "far" ? { x: 0, y: 1 } : w === "audience" ? { x: 0, y: -1 } : w === "blue" ? { x: 1, y: 0 } : { x: -1, y: 0 };
}

export type ElementKind = "pollen" | "nectarRed" | "nectarBlue";

export const ELEMENT: Record<ElementKind, { diaIn: number; massKg: number; color: string }> = {
  // Competition Manual 9.8: POLLEN ~2.8 in yellow, NECTAR ~3.6 in red/blue, Gopher ResisDent
  // polyethylene balls with holes, "not perfectly spherical and may vary in size"; 40 POLLEN and
  // 8 + 8 NECTAR per MATCH. Masses: AndyMark's BIOBUZZ scoring elements listing (0.055 / 0.091 lb).
  pollen: { diaIn: 2.8, massKg: 0.025, color: "#f2c200" },
  nectarRed: { diaIn: 3.6, massKg: 0.041, color: "#d42a2a" },
  nectarBlue: { diaIn: 3.6, massKg: 0.041, color: "#2a5bd4" },
};

export interface Rect {
  xMin: number;
  xMax: number;
  yMin: number;
  yMax: number;
}

/** Zones, inches. LOADING ZONE: 23 in along the alliance wall by 11 in deep, on the far half. */
export const ZONES: { loading: Record<Alliance, Rect>; garden: Record<Alliance, Rect> } = {
  loading: {
    red: { xMin: -72, xMax: -61, yMin: 25, yMax: 48 },
    blue: { xMin: 61, xMax: 72, yMin: -48, yMax: -25 },
  },
  // GARDEN: 23 x 2 in strip along the audience (red) / far (blue) wall in opposite corners (estimated placement)
  garden: {
    red: { xMin: -72, xMax: -49, yMin: -72, yMax: -70 },
    blue: { xMin: 49, xMax: 72, yMin: 70, yMax: 72 },
  },
};

/** Red owns columns A-C (x < 0) during AUTO, blue D-F (x > 0). */
export function allianceSideOf(xIn: number): Alliance {
  return xIn < 0 ? "red" : "blue";
}

export const APRILTAG = {
  sizeIn: 3.25,
  /** Tag centre offsets across the cell from the cluster centre (Fig 9-15). */
  offsetsIn: [-6.5, -2.75, 2.75, 6.5],
  /** Cluster centre distance in from the cell opening (reference holes 9.938 in, tags 2.75 in forward of them). */
  fromOpeningIn: 9.938 - 2.75,
} as const;

export const ROBOT_RULES = {
  startCubeIn: 18,
  controlLimit: 4,
  autoSeconds: 30,
  transitionSeconds: 8,
  /** Manual 10.4: TELEOP is the last 2:00 of the MATCH. */
  teleopSeconds: 120,
  /**
   * The last 60 s of the MATCH: G410 (NECTAR may go into a FLOWER), G426.B (all remaining NECTAR
   * may be entered), and FLOWER scoring "cannot begin until there is one minute remaining".
   */
  endgameSeconds: 60,
  /** NECTAR staged in each ALLIANCE AREA (10.3.1.B.ii); one more may be entered per TIP (G426.A). */
  allianceAreaNectar: 5,
} as const;

/**
 * Fouls (Competition Manual TU13, section 11): points credited to the opponent. G407 (more than 4
 * SCORING ELEMENTS CONTROLLED) is a VERBAL WARNING, and a MAJOR FOUL + YELLOW CARD per MATCH if
 * STRATEGIC. Its examples of STRATEGIC: picking up 6 or more; multiple instances of more than
 * MOMENTARY (about 3 s) control of 5 or more; REPEATED instances, even with a keep-4 sorter. The
 * simulator reads "repeated" as 3 or more instances.
 */
export const FOULS = {
  minor: 5,
  major: 20,
  momentaryS: 3,
  g407StrategicHeld: 6,
  g407StrategicLongInstances: 2,
  g407RepeatedInstances: 3,
} as const;

/** Competition Manual TU15 Table 10-2. */
export const POINTS = {
  leave: 3,
  autoPark: 5,
  tip: 20,
  cellElement: 2,
  /** TELEOP: assessed at the end of the MATCH. */
  teleopPark: 5,
  /** The ALLIANCE with the bottom-most NECTAR of its colour scoring in a FLOWER. */
  flowerBottomNectar: 5,
  /** Each POLLEN/NECTAR scoring in a FLOWER, to the ALLIANCE whose NECTAR is top-most (its owner). */
  flowerElement: 2,
  /** Each POLLEN/NECTAR at least partly in a GARDEN, to that GARDEN's ALLIANCE. */
  gardenElement: 1,
} as const;
