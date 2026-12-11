/**
 * A scenario is one fully specified set of match conditions. Scenario *sets* (configs/scenarios)
 * describe distributions; src/batch/scenarios.ts samples concrete scenarios from them.
 */
import type { Alliance, CellSide } from "../field/spec.ts";

export interface StartPose {
  alliance: Alliance;
  /** Robot centre, inches, field frame; "wall" = flush against the alliance wall. */
  xIn: number | "wall";
  yIn: number;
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
  camera: { rangeNoise: number; angleNoiseDeg: number; dropout: number; extraLatencyS: number };
  /** Cell tip threshold (kg). */
  tipMassKg: number;
  /** Which cells start raised. */
  hiveUp: Record<Alliance, CellSide>;
  /** Pinpoint pod scale errors (fraction). */
  odometryScaleError: { x: number; y: number };
  imuDriftDegPerMin: number;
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
    tipMassKg: 0.195,
    hiveUp: { red: "audience", blue: "far" },
    odometryScaleError: { x: 0, y: 0 },
    imuDriftDegPerMin: 0.3,
  };
}
