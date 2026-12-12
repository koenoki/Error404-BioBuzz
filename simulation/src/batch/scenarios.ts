/**
 * Scenario sets (R-O3): a YAML file of ranges, sampled into concrete scenarios with seeds derived
 * from the set's seed, so a set always yields the same scenarios and every run is reproducible.
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { defaultScenario, type Scenario, type StartPose } from "../sim/scenario.ts";
import { loadStarts, resolveStart } from "../sim/starts.ts";
import { Rng } from "../sim/rng.ts";
import { passesTipChecks } from "../field/tip.ts";

const SETS_DIR = resolve(import.meta.dir, "../../configs/scenarios");

type Range = [number, number];
type Sigma<K extends string> = { sigma: Record<K, number> };

export interface ScenarioSetSpec {
  name: string;
  /** Held-out sets are only run by `sim promote`. */
  heldout?: boolean;
  seed: number;
  count: number;
  starts: string[];
  startError?: Sigma<"xIn" | "yIn" | "headingDeg">;
  initWaitS?: Range;
  batteryV?: Range;
  frictionScale?: Range;
  motorVariation?: Sigma<"torqueScale" | "speedScale">;
  launcherSpreadScale?: Range;
  launcherEfficiencyScale?: Range;
  intakeSuccessScale?: Range;
  camera?: Partial<Record<"rangeNoise" | "angleNoiseDeg" | "dropout" | "extraLatencyS" | "lightingGain" | "pixelNoise", Range>>;
  /** HIVE tip model (src/field/tip.ts): drawn until it passes TIP_CHECKS (FIRST's field check, team data). */
  tipMassKg?: Range;
  tipKickKg?: Range;
  odometryScaleError?: Sigma<"x" | "y">;
  imuDriftDegPerMin?: Range;
  /**
   * Alliance partner volleys into our HIVE: each is drawn independently; `pollen` is an integer
   * range (inclusive) and `prob` the chance the volley happens at all (default 1).
   */
  partner?: { atS: Range; pollen: Range; prob?: number }[];
}

export interface ScenarioSet {
  spec: ScenarioSetSpec;
  /** Hash of the spec: results are comparable only within the same set version. */
  sha: string;
  path: string;
}

export function loadScenarioSet(nameOrPath: string): ScenarioSet {
  const path = existsSync(nameOrPath) ? resolve(nameOrPath) : join(SETS_DIR, `${nameOrPath}.yaml`);
  if (!existsSync(path)) throw new Error(`no scenario set ${nameOrPath} (looked for ${path})`);
  const text = readFileSync(path, "utf8");
  const spec = Bun.YAML.parse(text) as ScenarioSetSpec;
  for (const k of ["name", "seed", "count", "starts"] as const) if (spec[k] === undefined) throw new Error(`${path}: missing "${k}"`);
  if (!Array.isArray(spec.starts) || spec.starts.length === 0) throw new Error(`${path}: "starts" must be a non-empty list`);
  const sha = createHash("sha256").update(JSON.stringify(spec)).digest("hex").slice(0, 12);
  return { spec, sha, path };
}

/** The other alliance's version of a named start (red-pos1 <-> blue-pos1), if it exists. */
export function mirrorStartName(name: string, starts = loadStarts()): string | null {
  const m = name.startsWith("red-") ? "blue-" + name.slice(4) : name.startsWith("blue-") ? "red-" + name.slice(5) : null;
  return m && starts[m] ? m : null;
}

/** Start names a set uses for an OpMode whose default start is `opmodeStart`. */
export function setStarts(spec: ScenarioSetSpec, opmodeStart: string, starts = loadStarts()): string[] {
  const out: string[] = [];
  for (const s of spec.starts) {
    const name = s === "opmode" ? opmodeStart : s === "mirror" ? mirrorStartName(opmodeStart, starts) : s;
    if (name === null) throw new Error(`start ${opmodeStart} has no mirror in configs/starts.yaml`);
    if (!starts[name] && !name.includes(",")) throw new Error(`no start named ${name} in configs/starts.yaml`);
    if (!out.includes(name)) out.push(name);
  }
  return out;
}

/**
 * The set's scenarios: scenario i uses start i mod |starts| and its own seeded draws, so adding a
 * parameter to the set changes only that parameter's values.
 */
export function sampleScenarios(set: ScenarioSet, opmodeStart: string, motorNames: string[], starts = loadStarts()): Scenario[] {
  const spec = set.spec;
  const names = setStarts(spec, opmodeStart, starts);
  const out: Scenario[] = [];
  for (let i = 0; i < spec.count; i++) {
    const startName = names[i % names.length]!;
    const start: StartPose = resolveStart(startName, starts);
    const seed = (spec.seed + i * 7919) >>> 0;
    const root = new Rng(seed);
    const u = (key: string, r: Range | undefined, dflt: number) => (r ? root.fork(key).uniform(r[0], r[1]) : dflt);
    const g = (key: string, sigma: number | undefined) => (sigma ? root.fork(key).gauss() * sigma : 0);
    const base = defaultScenario(start, seed);
    const se = spec.startError?.sigma;
    const mv = spec.motorVariation?.sigma;
    const motorVariation: Scenario["motorVariation"] = {};
    if (mv) {
      // each motor's draw is keyed by its name, so it doesn't depend on the list
      for (const name of motorNames)
        motorVariation[name] = { torqueScale: 1 + g(`mt:${name}`, mv.torqueScale), speedScale: 1 + g(`ms:${name}`, mv.speedScale) };
    }
    const cam = spec.camera ?? {};
    const odo = spec.odometryScaleError?.sigma;
    out.push({
      ...base,
      id: `${spec.name}-${String(i).padStart(3, "0")}`,
      seed,
      startError: { xIn: g("sx", se?.xIn), yIn: g("sy", se?.yIn), headingDeg: g("sh", se?.headingDeg) },
      initWaitS: u("init", spec.initWaitS, base.initWaitS),
      batteryV: u("batt", spec.batteryV, base.batteryV),
      frictionScale: u("fric", spec.frictionScale, base.frictionScale),
      motorVariation,
      launcherSpreadScale: u("lspread", spec.launcherSpreadScale, base.launcherSpreadScale),
      launcherEfficiencyScale: u("leff", spec.launcherEfficiencyScale, base.launcherEfficiencyScale),
      intakeSuccessScale: u("intake", spec.intakeSuccessScale, base.intakeSuccessScale),
      camera: {
        rangeNoise: u("crn", cam.rangeNoise, base.camera.rangeNoise),
        angleNoiseDeg: u("can", cam.angleNoiseDeg, base.camera.angleNoiseDeg),
        dropout: u("cdo", cam.dropout, base.camera.dropout),
        extraLatencyS: u("clat", cam.extraLatencyS, base.camera.extraLatencyS),
        lightingGain: u("clight", cam.lightingGain, 1),
        pixelNoise: u("cpix", cam.pixelNoise, 2),
      },
      ...sampleTip(spec, root, base),
      odometryScaleError: { x: g("ox", odo?.x), y: g("oy", odo?.y) },
      imuDriftDegPerMin: u("imu", spec.imuDriftDegPerMin, base.imuDriftDegPerMin),
      ...(spec.partner ? { partner: samplePartner(spec.partner, root) } : {}),
    });
    (out[out.length - 1] as Scenario & { startName?: string }).startName = startName;
  }
  return out;
}

/**
 * A HIVE that passes the tip checks (TIP_CHECKS): FIRST's field check and the team's observation.
 * Drawn from the set's ranges, again and again until one passes, so every scenario's HIVE behaves
 * like a real, calibrated one; which of them a field is varies.
 */
function sampleTip(spec: ScenarioSetSpec, root: Rng, base: Scenario): { tipMassKg: number; tipKickKg: number } {
  if (!spec.tipMassKg && !spec.tipKickKg) return { tipMassKg: base.tipMassKg, tipKickKg: base.tipKickKg };
  for (let k = 0; k < 1000; k++) {
    const r = root.fork(`tip${k}`);
    const m = { holdKg: spec.tipMassKg ? r.uniform(...spec.tipMassKg) : base.tipMassKg, kickKg: spec.tipKickKg ? r.uniform(...spec.tipKickKg) : base.tipKickKg };
    if (passesTipChecks(m)) return { tipMassKg: m.holdKg, tipKickKg: m.kickKg };
  }
  throw new Error(`${spec.name}: no HIVE in tipMassKg ${JSON.stringify(spec.tipMassKg)}, tipKickKg ${JSON.stringify(spec.tipKickKg)} passes the tip checks (bun sim hive-check)`);
}

function samplePartner(spec: NonNullable<ScenarioSetSpec["partner"]>, root: Rng): NonNullable<Scenario["partner"]> {
  const out: NonNullable<Scenario["partner"]> = [];
  spec.forEach((v, k) => {
    const r = root.fork(`partner${k}`);
    const happens = r.next() < (v.prob ?? 1);
    const atS = r.uniform(v.atS[0], v.atS[1]);
    const pollen = Math.floor(r.uniform(v.pollen[0], v.pollen[1] + 1 - 1e-9));
    if (happens && pollen > 0) out.push({ atS: Math.round(atS * 100) / 100, pollen });
  });
  return out;
}
