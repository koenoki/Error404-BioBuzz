/**
 * A scenario is one fully specified set of match conditions. Scenario *sets* (configs/scenarios)
 * describe distributions; src/batch/scenarios.ts samples concrete scenarios from them.
 */
import { ELEMENT, HIVE, type Alliance, type CellSide, type ElementKind } from "../field/spec.ts";

export interface StartPose {
  alliance: Alliance;
  /** Robot centre, inches, field frame; "wall" = flush against the alliance wall. */
  xIn: number | "wall";
  /**
   * Robot centre, inches; "wall" = flush against the end wall (audience or far) behind the
   * alliance's own HIVE's raised cell: the audience wall for red, the far wall for blue.
   */
  yIn: number | "wall";
  /** Heading in degrees (0 = +X, toward the blue wall; CCW positive), or "aim:<alliance>" to face that hive's raised cell. */
  heading: number | string;
}

export interface Scenario {
  id: string;
  seed: number;
  start: StartPose;
  /** Offsets added to the nominal start (placement error). */
  startError: { xIn: number; yIn: number; headingDeg: number };
  /** Seconds between INIT finishing (waitForStart) and the START press. */
  initWaitS: number;
  /** Battery open-circuit voltage. */
  batteryV: number;
  /** Multipliers on the robot's nominal parameters. */
  frictionScale: number;
  /** Per-motor torque/speed scale, by device name (missing = 1). */
  motorVariation: Record<string, { torqueScale: number; speedScale: number }>;
  launcherSpreadScale: number;
  launcherEfficiencyScale: number;
  intakeSuccessScale: number;
  camera: {
    rangeNoise: number;
    angleNoiseDeg: number;
    dropout: number;
    extraLatencyS: number;
    /** Faithful camera: brightness multiplier (lighting, exposure; default 1). */
    lightingGain?: number;
    /** Faithful camera: sensor read noise, luminance units 0..255 (default 2). */
    pixelNoise?: number;
  };
  /** Load a cell holds when balls are set in gently; it tips at this or more (kg). See src/field/tip.ts. */
  tipMassKg: number;
  /** Extra load a POLLEN landing at 2 m/s adds as it lands (kg); scales with the ball's energy. */
  tipKickKg: number;
  /** Which cells start raised. */
  hiveUp: Record<Alliance, CellSide>;
  /** Pinpoint pod scale errors (fraction). */
  odometryScaleError: { x: number; y: number };
  imuDriftDegPerMin: number;
  /**
   * Our alliance partner's scoring into our HIVE (not simulated as a robot): each volley puts
   * `pollen` POLLEN into whichever of our CELLs is raised at `atS` (match seconds), one every
   * 0.3 s, as if launched in. POLLEN arriving while the HIVE tips misses. Empty = no partner.
   */
  partner?: { atS: number; pollen: number }[];
  /** Extra elements on the field at the start (field inches), e.g. NECTAR for a drill or a test. */
  extraElements?: { kind: "pollen" | "nectarRed" | "nectarBlue"; xIn: number; yIn: number }[];
}

export function defaultScenario(start: StartPose, seed = 1): Scenario {
  return {
    id: `nominal-${seed}`,
    seed,
    start,
    startError: { xIn: 0, yIn: 0, headingDeg: 0 },
    initWaitS: 1.0,
    batteryV: 13.0,
    frictionScale: 1,
    motorVariation: {},
    launcherSpreadScale: 1,
    launcherEfficiencyScale: 1,
    intakeSuccessScale: 1,
    camera: { rangeNoise: 0.01, angleNoiseDeg: 0.5, dropout: 0.05, extraLatencyS: 0 },
    tipMassKg: HIVE.tipMassKg,
    tipKickKg: HIVE.tipKickKg,
    hiveUp: { red: "audience", blue: "far" },
    odometryScaleError: { x: 0, y: 0 },
    imuDriftDegPerMin: 0.3,
  };
}

/**
 * A HIVE tip threshold as field staff calibrate it (setup guide: "tips at 8 POLLEN or 3 NECTAR +
 * 3 POLLEN"): the load a cell holds when balls are set in gently, either a mass in kg ("0.195")
 * or the smallest load set in gently that tips it, as counts ("8 pollen", "3 nectar + 3 pollen").
 * A count gives a threshold just below that load's mass. A landing ball can tip a lighter load
 * (Scenario.tipKickKg).
 */
export function parseTipThreshold(s: string): number {
  const t = s.trim().toLowerCase();
  if (/^[0-9.]+\s*(kg)?$/.test(t)) {
    const kg = Number.parseFloat(t);
    if (!(kg > 0 && kg < 2)) throw new Error(`tip threshold ${s}: expected a mass in kg such as 0.195`);
    return kg;
  }
  let kg = 0;
  for (const part of t.split("+")) {
    const m = /^\s*(\d+)\s*(pollen|nectar)\s*$/.exec(part);
    if (!m) throw new Error(`tip threshold "${s}": expected a mass in kg or counts like "8 pollen" or "3 nectar + 3 pollen"`);
    const kind: ElementKind = m[2] === "pollen" ? "pollen" : "nectarRed";
    kg += Number(m[1]) * ELEMENT[kind].massKg;
  }
  if (kg <= 0) throw new Error(`tip threshold "${s}" is empty`);
  return kg - 0.001; // the load that tips it must reach the threshold
}

/** Partner volleys as COUNT@SECONDS, comma-separated: "4@3,2@15" = 4 POLLEN from 3 s, 2 from 15 s. */
export function parsePartner(s: string): NonNullable<Scenario["partner"]> {
  return s.split(",").map((part) => {
    const m = /^\s*(\d+)\s*@\s*([0-9.]+)\s*$/.exec(part);
    if (!m) throw new Error(`--partner "${s}": expected COUNT@SECONDS volleys like 4@3,2@15`);
    return { pollen: Number(m[1]), atS: Number(m[2]) };
  });
}
