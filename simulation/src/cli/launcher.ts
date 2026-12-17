/**
 * `bun sim launcher ...`: the launcher design simulator (doc/simulation/LAUNCHER-SIM.md).
 *
 *   launcher list                                  designs in configs/launchers
 *   launcher info <design>                         parts, materials, masses, wheels, feed, warnings
 *   launcher materials                             the material library
 *   launcher shoot <design> [--tps 1300] [--element pollen] [--from red-hive | --distance 40]
 *                  [--bearing 30 [--turn-with robot|turret] [--heading deg]] [--servo name=0.6]
 *                                                  one shot, in detail
 *   launcher sweep <design> [--speeds 1000:1600:50] [--n 100] [--element pollen]
 *                  [--from red-hive | --distance 40 [--lateral 0]] [--burst N] [--firing steady|gate] [--cell-balls N[:kind]]
 *                  [--workers K] [--seed 1]
 *                                                  success rate against flywheel speed -> runs/launcher/*.json
 *   launcher report <design> [--element pollen] [--from red-hive | --distance 40] [--quick]
 *                                                  the reliability report: gap and squeeze, hit rate
 *                                                  against speed fired as the code fires, the
 *                                                  recommended speed, and what the estimates change
 *   launcher angles <design> [--distance 60] [--bearings=-60:60:15] [--turn-with robot,turret]
 *                  [--speeds 1000:1600:50] [--n 60] [--element pollen] [--cell-balls N[:kind]]
 *                                                  success rate and spin from around the HIVE, aiming
 *                                                  by turning the robot vs the turret -> runs/launcher/*.json
 *   launcher compare <design> <observations.yaml>  simulation vs measurements of the real launcher
 *   launcher fit <design> <observations.yaml> [--params stiffness,wheelFriction]
 *                                                  fit the calibration multipliers to the measurements
 *   launcher export-cad <design> --out file.glb    the design's geometry as GLB (e.g. generated geometry)
 */
import { parseArgs } from "node:util";
import { writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { listDesigns, loadDesign } from "../launcher/design.ts";
import { buildModel, describeModel, motorOf, surfaceSpeed } from "../launcher/model.ts";
import { cloneDrive, makeBattery, makeDrives, sampleShotVariation, simulateShot, spinUp, NO_VARIATION, type Placement } from "../launcher/shot.ts";
import { parseSpeeds, type SweepOptions, type SweepResult } from "../launcher/sweep.ts";
import { resolvePose } from "../launcher/aim.ts";
import { describeGaps } from "../launcher/gap.ts";
import { describeReport, report } from "../launcher/report.ts";
import { angles, type AnglesResult } from "../launcher/angles.ts";
import { sweepParallel } from "../launcher/parallel.ts";
import { compare, fit, loadObservations, FIT_PARAMS, type Comparison, type FitParam } from "../launcher/calibrate.ts";
import { MATERIALS } from "../physics/materials.ts";
import { toGlb } from "../cad/load.ts";
import { Rng } from "../sim/rng.ts";
import { SIM_ROOT } from "../sim/run.ts";
import { anglesKey, reportKey, saveLauncherRun, sweepKey } from "../batch/launcher-runs.ts";

const RUNS_DIR = join(SIM_ROOT, "runs");
export const LAUNCHER_RUNS = join(RUNS_DIR, "launcher");

function die(msg: string): never {
  console.error(msg);
  process.exit(1);
}

const placementOptions = {
  from: { type: "string" },
  distance: { type: "string" },
  lateral: { type: "string" },
  alliance: { type: "string", default: "red" },
  aim: { type: "string", default: "launcher" },
  bearing: { type: "string" },
  "turn-with": { type: "string" },
  heading: { type: "string" },
  servo: { type: "string", multiple: true },
} as const;

function placementFrom(v: { from?: string; distance?: string; lateral?: string; alliance?: string; aim?: string; bearing?: string; "turn-with"?: string; heading?: string }): Placement {
  if (v.bearing !== undefined || v["turn-with"] !== undefined) {
    const d = Number(v.distance ?? 60);
    const b = Number(v.bearing ?? 0);
    if (!(d > 0) || !Number.isFinite(b) || Math.abs(b) > 90) die("--bearing: degrees around the CELL from straight out (-90 to 90, + = left facing the HIVE), with --distance inches");
    const tw = v["turn-with"] ?? "robot";
    if (tw !== "robot" && tw !== "turret") die("--turn-with: robot or turret");
    return { alliance: v.alliance === "blue" ? "blue" : "red", distanceIn: d, lateralIn: Number(v.lateral ?? 0), bearingDeg: b, turnWith: tw, headingDeg: v.heading !== undefined ? Number(v.heading) : undefined };
  }
  if (v.distance !== undefined) {
    const d = Number(v.distance);
    if (!(d > 0)) die(`--distance: inches from the raised CELL's opening, e.g. 40`);
    return { alliance: v.alliance === "blue" ? "blue" : "red", distanceIn: d, lateralIn: Number(v.lateral ?? 0), aim: v.aim === "robot" ? "robot" : "launcher" };
  }
  return { start: v.from ?? "red-hive" };
}

/** `-60:60:15` or `-30,0,30` (deg, -90 to 90). */
function parseBearings(v: string): number[] {
  let out: number[];
  if (v.includes(":")) {
    const [a, b, c] = v.split(":").map(Number);
    if (![a, b, c].every((x) => Number.isFinite(x)) || !(c! > 0) || b! < a!) die(`--bearings ${v}: from:to:step`);
    out = [];
    for (let x = a!; x <= b! + 1e-9; x += c!) out.push(Math.round(x * 100) / 100);
  } else out = v.split(",").map((x) => Number(x.trim()));
  if (!out.length || out.some((x) => !Number.isFinite(x) || Math.abs(x) > 90)) die(`--bearings ${v}: degrees from -90 to 90`);
  return out;
}

/** `--servo backwall=0.6` (repeatable). */
function servoOverrides(v: string[] | undefined): Record<string, number> | undefined {
  if (!v?.length) return undefined;
  const out: Record<string, number> = {};
  for (const s of v) {
    const [name, pos] = s.split("=");
    const p = Number(pos);
    if (!name || !(p >= 0 && p <= 1)) die(`--servo ${s}: name=position, position 0-1`);
    out[name] = p;
  }
  return out;
}

export function placementLabel(p: Placement): string {
  if ("start" in p) return p.start;
  const at = `${p.distanceIn} in from the ${p.alliance} CELL`;
  if (p.bearingDeg !== undefined || p.turnWith) return `${at} at bearing ${p.bearingDeg ?? 0} deg, aimed by turning the ${p.turnWith ?? "robot"}`;
  return `${at}${p.lateralIn ? `, ${p.lateralIn} in left` : ""}`;
}

export async function cmdLauncher(args: string[]): Promise<void> {
  const [sub, ...rest] = args;
  try {
    switch (sub) {
      case "list":
        for (const n of listDesigns()) {
          const d = loadDesign(n).design;
          console.log(`${n.padEnd(24)} ${d.elements.join("+").padEnd(13)} ${d.description ?? ""}`);
        }
        return;
      case "materials":
        for (const m of Object.values(MATERIALS))
          console.log(`${m.name.padEnd(14)} ${String(m.density).padStart(5)} kg/m3  E ${(m.youngsPa / 1e6).toFixed(1).padStart(8)} MPa  mu ${m.muStatic.toFixed(2)}/${m.muKinetic.toFixed(2)}  bounce x${m.restitutionFactor}  ${m.note ?? ""}`);
        return;
      case "info": {
        if (!rest[0]) die("usage: bun sim launcher info <design>");
        const mdl = buildModel(rest[0]);
        console.log(describeModel(mdl));
        for (const line of describeGaps(mdl)) console.log(line);
        return;
      }
      case "shoot":
        return await shoot(rest);
      case "sweep":
        return await sweepCmd(rest);
      case "report":
        return await reportCmd(rest);
      case "angles":
        return await anglesCmd(rest);
      case "compare":
      case "fit":
        return await calibrateCmd(sub, rest);
      case "export-cad": {
        const { values, positionals } = parseArgs({ args: rest, allowPositionals: true, options: { out: { type: "string" } } });
        if (!positionals[0] || !values.out) die("usage: bun sim launcher export-cad <design> --out file.glb");
        const mdl = buildModel(positionals[0]);
        writeFileSync(values.out, toGlb(mdl.parts.map((p) => p.mesh)));
        console.log(`wrote ${values.out} (${mdl.parts.length} parts, robot frame, metres)`);
        return;
      }
      default:
        console.log("usage: bun sim launcher list | info | materials | shoot | sweep | angles | compare | fit | export-cad   (see src/cli/launcher.ts)");
        if (sub) process.exit(1);
    }
  } catch (e) {
    const msg = (e as Error).message;
    die(/argument is ambiguous/.test(msg) ? `${msg.split("\n")[0]} Write it as --option=value (e.g. --bearings=-60:60:15).` : msg);
  }
}

async function shoot(args: string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: { tps: { type: "string", default: "1300" }, element: { type: "string" }, seed: { type: "string" }, "no-variation": { type: "boolean" }, ...placementOptions },
  });
  if (!positionals[0]) die("usage: bun sim launcher shoot <design> [--tps 1300] [--from red-hive | --distance 40]");
  const mdl = buildModel(positionals[0]);
  const element = (values.element ?? mdl.design.elements[0]) as "pollen" | "nectar";
  const tps = Number(values.tps);
  if (!mdl.design.elements.includes(element)) die(`${mdl.design.name} does not fire ${element}`);
  const placement = placementFrom(values);
  const pose = resolvePose(mdl, placement, element, tps);
  const battery = makeBattery(mdl);
  const drives = makeDrives(mdl, tps);
  const spin = spinUp(drives, battery);
  const variation = values["no-variation"] ? NO_VARIATION : sampleShotVariation(mdl, new Rng(Number(values.seed ?? 1)), element);
  const t0 = performance.now();
  const r = simulateShot(mdl, { element, pose, drives: drives.map(cloneDrive), battery, variation, recoverS: 1.5, servoPositions: servoOverrides(values.servo) });
  const w = mdl.wheels[0]!;
  console.log(`${mdl.design.name}: ${element} at ${tps} ticks/s (wheel ${((tps / motorOf(w).ticksPerRev) * 60 * w.ratio).toFixed(0)} rpm, surface ${surfaceSpeed(w, tps).toFixed(2)} m/s), from ${placementLabel(placement)}`);
  console.log(`  robot at (${(pose.x / 0.0254).toFixed(1)}, ${(pose.y / 0.0254).toFixed(1)}) in, heading ${((pose.h * 180) / Math.PI).toFixed(1)} deg${mdl.turret ? `, turret ${(pose.turretDeg ?? 0).toFixed(1)} deg (this shot ${r.turretDeg.toFixed(1)})` : ""}`);
  console.log(`  spin-up ${spin.toFixed(2)} s; outcome: ${r.outcome.toUpperCase()}`);
  if (r.exit) {
    const e = r.exit;
    console.log(`  exit: ${e.speed.toFixed(2)} m/s at ${e.elevationDeg.toFixed(1)} deg up, ${e.yawDeg.toFixed(1)} deg yaw, from ${(e.pos.z / 0.0254).toFixed(1)} in high; ${e.backspinRpm >= 0 ? "backspin" : "topspin"} ${Math.abs(e.backspinRpm).toFixed(0)} rpm, sidespin ${e.sidespinRpm.toFixed(0)}, rifle ${e.rifleRpm.toFixed(0)} rpm`);
    if (r.arrival) console.log(`  at the CELL: ${r.arrival.speed.toFixed(2)} m/s, ${r.arrival.yawDeg.toFixed(1)} deg from straight in, ${r.arrival.descentDeg.toFixed(0)} deg down; ${r.arrival.spin.backspinRpm >= 0 ? "backspin" : "topspin"} ${Math.abs(r.arrival.spin.backspinRpm).toFixed(0)} rpm about its cross axis, sidespin ${r.arrival.spin.sidespinRpm.toFixed(0)} rpm`);
    console.log(`  in the launcher ${(r.timeInLauncherS * 1000).toFixed(0)} ms, peak squeeze ${r.peakSqueezeN.toFixed(0)} N; flight ${r.flightS.toFixed(2)} s${r.entrySpeed !== null ? `, entered the CELL at ${r.entrySpeed.toFixed(2)} m/s` : ""}`);
    if (r.frame) console.log(`  frame gave ${r.frame.peakMm.toFixed(2)} mm and twisted ${r.frame.peakDeg.toFixed(2)} deg under the ball`);
  }
  console.log(`  flywheel: ${r.wheel.atFeedTps} ticks/s at the feed, low ${r.wheel.minTps} (-${r.wheel.dropPct.toFixed(1)} %), back within 2 % after ${r.wheel.recoverS === null ? "> 1.5" : r.wheel.recoverS.toFixed(2)} s`);
  for (const sl of r.servoLoads) console.log(`  servo ${sl.name} at ${sl.position}: peak ${sl.peakNm.toFixed(3)} N m from the ball, stall ${sl.stallNm.toFixed(2)} N m${sl.peakNm > sl.stallNm ? "  BACK-DRIVEN" : ""}`);
  console.log(`  (${(performance.now() - t0).toFixed(0)} ms)`);
}

async function anglesCmd(args: string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      distance: { type: "string", default: "60" },
      bearings: { type: "string", default: "-60:60:15" },
      "turn-with": { type: "string" },
      heading: { type: "string" },
      alliance: { type: "string", default: "red" },
      speeds: { type: "string", default: "1000:1600:50" },
      n: { type: "string", default: "60" },
      element: { type: "string" },
      "cell-balls": { type: "string" },
      workers: { type: "string" },
      seed: { type: "string", default: "1" },
      out: { type: "string" },
    },
  });
  if (!positionals[0]) die("usage: bun sim launcher angles <design> [--distance 60] [--bearings=-60:60:15] [--turn-with robot,turret] [--speeds 1000:1600:50] [--n 60]   (a value starting with - needs =)");
  const loaded = loadDesign(positionals[0]);
  const element = (values.element ?? loaded.design.elements[0]) as "pollen" | "nectar";
  if (!loaded.design.elements.includes(element)) die(`${loaded.design.name} does not fire ${element}`);
  const bearings = parseBearings(values.bearings);
  const turnWith = (values["turn-with"] ?? (loaded.design.turret ? "robot,turret" : "robot")).split(",").map((s) => s.trim());
  for (const t of turnWith) if (t !== "robot" && t !== "turret") die(`--turn-with ${t}: robot or turret`);
  if (turnWith.includes("turret") && !loaded.design.turret) die(`${loaded.design.name} has no turret`);
  let last = 0;
  const r = await angles(loaded, {
    element,
    alliance: values.alliance === "blue" ? "blue" : "red",
    distanceIn: Number(values.distance),
    bearings,
    turnWith: turnWith as ("robot" | "turret")[],
    speeds: parseSpeeds(values.speeds),
    n: Number(values.n),
    seed: Number(values.seed),
    cellBalls: parseCellBalls(values["cell-balls"]),
    headingDeg: values.heading !== undefined ? Number(values.heading) : undefined,
    workers: values.workers ? Number(values.workers) : undefined,
    onProgress: (d, t) => {
      const pct = Math.floor((100 * d) / t);
      if (pct >= last + 5 && process.stderr.isTTY) {
        last = pct;
        process.stderr.write(`\r  ${pct} %`);
      }
    },
  });
  if (process.stderr.isTTY) process.stderr.write("\r");
  printAngles(r);
  const key = anglesKey({ element, alliance: r.alliance, distanceIn: r.distanceIn, bearings, turnWith, speeds: r.speeds, n: r.n, seed: r.seed, cellBalls: parseCellBalls(values["cell-balls"]), headingDeg: values.heading !== undefined ? Number(values.heading) : undefined });
  const out = saveLauncherRun(RUNS_DIR, loaded, r, key, values.out);
  console.log(`  saved ${relative(process.cwd(), out)}   (bun sim view -> Launcher design)`);
}

export function printAngles(r: AnglesResult): void {
  console.log(`${r.design}: ${r.element} from ${r.distanceIn} in around the ${r.alliance} CELL, ${r.n} shots per speed, speeds ${r.speeds[0]}-${r.speeds[r.speeds.length - 1]} ticks/s`);
  console.log("  bearing  aim     heading turret  best   rate (95% CI)   exit spin rpm (back/side/rifle)   at the CELL: back/side/in-axis rpm, yaw   misses at best");
  for (const row of r.rows) {
    const head = `  ${String(row.bearingDeg).padStart(6)}   ${row.turnWith.padEnd(6)}`;
    if (!row.ok) {
      console.log(`${head}  cannot aim: ${row.error}`);
      continue;
    }
    const f = (s: { mean: number } | undefined, d = 0) => (s && Number.isFinite(s.mean) ? s.mean.toFixed(d) : "-");
    const misses = row.outcomes ? Object.entries(row.outcomes).filter(([k, v]) => k !== "scored" && v).map(([k, v]) => `${k} ${v}`).join(", ") : "";
    const best = row.best ? `${String(row.best.tps).padStart(5)}  ${(row.best.rate * 100).toFixed(0).padStart(3)}% (${(row.best.ci[0] * 100).toFixed(0)}-${(row.best.ci[1] * 100).toFixed(0)})` : "    -     0%        ";
    console.log(
      `${head} ${row.headingDeg.toFixed(1).padStart(7)} ${row.turretDeg.toFixed(1).padStart(6)}  ${best}   ${f(row.exit?.backspinRpm).padStart(6)} / ${f(row.exit?.sidespinRpm).padStart(5)} / ${f(row.exit?.rifleRpm).padStart(5)}        ${f(row.arrival?.backspinRpm).padStart(6)} / ${f(row.arrival?.sidespinRpm).padStart(5)} / ${f(row.arrival?.inAxisRpm).padStart(5)}, ${f(row.arrival?.yawDeg, 1).padStart(5)} deg   ${misses}`,
    );
  }
  const diffs = r.difference.filter((d) => d.points !== null);
  if (diffs.length) console.log(`  turret - robot (points at each one's best speed): ${diffs.map((d) => `${d.bearingDeg}: ${d.points! >= 0 ? "+" : ""}${d.points}`).join(", ")}`);
  for (const w of r.warnings) console.log(`  warning: ${w}`);
}

/** `--cell-balls 3` (of the element shot) or `--cell-balls 3:nectar`. */
function parseCellBalls(v: string | undefined): SweepOptions["cellBalls"] {
  if (!v) return undefined;
  const [n, kind] = v.split(":");
  const count = Number(n);
  if (!Number.isInteger(count) || count < 0 || count > 12) die(`--cell-balls ${v}: a count 0-12, optionally :pollen or :nectar`);
  if (kind === undefined) return count;
  if (kind !== "pollen" && kind !== "nectar") die(`--cell-balls ${v}: the kind is pollen or nectar`);
  return { kind, n: count };
}

export function printSweep(r: SweepResult): void {
  console.log(`${r.design}: ${r.element} from ${placementLabel(r.placement)} (robot at ${r.pose.xIn}, ${r.pose.yIn} in, heading ${r.pose.headingDeg} deg), ${r.n} shots per speed${r.burst > 1 ? `, bursts of ${r.burst}` : ""}`);
  console.log("  ticks/s   rpm  surface  hit rate (95% CI)    exit m/s       angle      spin rpm   drop  misses");
  for (const s of r.speeds) {
    const misses = Object.entries(s.outcomes)
      .filter(([k, v]) => k !== "scored" && v)
      .map(([k, v]) => `${k} ${v}`)
      .join(", ");
    const bar = "#".repeat(Math.round(s.rate * 20)).padEnd(20, ".");
    console.log(
      `  ${String(s.tps).padStart(7)} ${s.wheelRpm.toFixed(0).padStart(5)} ${s.surfaceMs.toFixed(1).padStart(6)}   ${(s.rate * 100).toFixed(0).padStart(3)}% (${(s.ci[0] * 100).toFixed(0).padStart(2)}-${(s.ci[1] * 100).toFixed(0).padStart(3)}) ${bar}  ${s.exitSpeed.mean.toFixed(2)}±${s.exitSpeed.sd.toFixed(2)}  ${s.elevationDeg.mean.toFixed(1)}±${s.elevationDeg.sd.toFixed(1)}  ${(s.backspinRpm.mean >= 0 ? "+" : "") + s.backspinRpm.mean.toFixed(0)}  ${s.wheelDropPct.mean.toFixed(1)}%  ${misses}`,
    );
  }
  if (r.best) console.log(`  best: ${r.best.tps} ticks/s (${(r.best.rate * 100).toFixed(0)} %); within 5 points: ${r.best.band[0]}-${r.best.band[1]}`);
  else console.log("  no speed scored");
  if (r.profile) {
    const p = r.profile;
    console.log(`  for the match simulator (robot config launcher): exitEfficiency ${p.exitEfficiency}, hoodAngleDeg ${p.hoodAngleDeg}, spread { speedPct: ${p.spread.speedPct}, angleDeg: ${p.spread.angleDeg} }, speedDropPerShot ${p.speedDropPerShot},`);
    console.log(`    spin { backspinRatio: ${p.spin.backspinRatio}, sidespinRatio: ${p.spin.sidespinRatio}, spreadPct: ${p.spin.spreadPct} }`);
  }
  for (const w of r.warnings) console.log(`  warning: ${w}`);
  console.log(`  ${r.elapsedS} s`);
}

async function sweepCmd(args: string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: { speeds: { type: "string", default: "1000:1600:50" }, n: { type: "string", default: "100" }, element: { type: "string" }, burst: { type: "string" }, firing: { type: "string" }, "cell-balls": { type: "string" }, workers: { type: "string" }, seed: { type: "string", default: "1" }, out: { type: "string" }, ...placementOptions },
  });
  if (!positionals[0]) die("usage: bun sim launcher sweep <design> [--speeds 1000:1600:50] [--n 100] [--from red-hive | --distance 40] [--cell-balls 3:nectar]");
  const loaded = loadDesign(positionals[0]);
  const element = (values.element ?? loaded.design.elements[0]) as "pollen" | "nectar";
  if (!loaded.design.elements.includes(element)) die(`${loaded.design.name} does not fire ${element}`);
  const speeds = parseSpeeds(values.speeds);
  const n = Number(values.n);
  let last = 0;
  const r = await sweepParallel(
    loaded,
    {
      element,
      placement: placementFrom(values),
      speeds,
      n,
      seed: Number(values.seed),
      burst: values.burst !== undefined ? Number(values.burst) : undefined,
      firing: firingFrom(values.firing),
      cellBalls: parseCellBalls(values["cell-balls"]),
      servoPositions: servoOverrides(values.servo),
      onProgress: (d, t) => {
        const pct = Math.floor((100 * d) / t);
        if (pct >= last + 10 && process.stderr.isTTY) {
          last = pct;
          process.stderr.write(`\r  ${pct} %`);
        }
      },
    },
    values.workers ? Number(values.workers) : undefined,
  );
  if (process.stderr.isTTY) process.stderr.write("\r");
  printSweep(r);
  const key = sweepKey({ element, placement: placementFrom(values), speeds, n, burst: values.burst !== undefined ? Number(values.burst) : undefined, firing: firingFrom(values.firing), seed: Number(values.seed), cellBalls: parseCellBalls(values["cell-balls"]), servoPositions: servoOverrides(values.servo) });
  const out = saveLauncherRun(RUNS_DIR, loaded, r, key, values.out);
  console.log(`  saved ${relative(process.cwd(), out)}   (bun sim view -> Launcher design)`);
}

function firingFrom(v: string | undefined): "steady" | "gate" | undefined {
  if (v === undefined) return undefined;
  if (v !== "steady" && v !== "gate") die("--firing: steady (every burst from a settled flywheel) or gate (as the code fires: from rest, gate at 90 %)");
  return v;
}

async function reportCmd(args: string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: { element: { type: "string" }, coarse: { type: "string" }, n: { type: "string" }, "fine-n": { type: "string" }, "sens-n": { type: "string" }, quick: { type: "boolean" }, seed: { type: "string", default: "1" }, out: { type: "string" }, ...placementOptions },
  });
  if (!positionals[0]) die("usage: bun sim launcher report <design> [--element pollen] [--from red-hive | --distance 40] [--coarse 900:1700:50] [--n 24] [--fine-n 60] [--sens-n 60] [--quick]");
  const loaded = loadDesign(positionals[0]);
  const elements = values.element ? [values.element as "pollen" | "nectar"] : undefined;
  if (elements && !loaded.design.elements.includes(elements[0]!)) die(`${loaded.design.name} does not fire ${elements[0]}`);
  let coarse: [number, number, number] | undefined;
  if (values.coarse) {
    const [a, b, c] = values.coarse.split(":").map(Number);
    if (![a, b, c].every((x) => Number.isFinite(x)) || !(c! > 0) || b! < a!) die("--coarse: from:to:step in ticks/s");
    coarse = [a!, b!, c!];
  }
  let last = 0;
  const r = await report(loaded, {
    elements,
    placement: placementFrom(values),
    coarse,
    n: values.n ? Number(values.n) : undefined,
    fineN: values["fine-n"] ? Number(values["fine-n"]) : undefined,
    sensN: values["sens-n"] ? Number(values["sens-n"]) : undefined,
    noSensitivity: values.quick,
    seed: Number(values.seed),
    onProgress: (d, t) => {
      const pct = Math.floor((100 * d) / t);
      if (pct >= last + 5 && process.stderr.isTTY) {
        last = pct;
        process.stderr.write(`\r  ${pct} %`);
      }
    },
  });
  if (process.stderr.isTTY) process.stderr.write("\r");
  console.log(describeReport(r));
  const key = reportKey(loaded, { elements, placement: placementFrom(values), quick: values.quick, seed: Number(values.seed), coarse, n: values.n ? Number(values.n) : undefined, fineN: values["fine-n"] ? Number(values["fine-n"]) : undefined, sensN: values["sens-n"] ? Number(values["sens-n"]) : undefined });
  const out = saveLauncherRun(RUNS_DIR, loaded, r, key, values.out);
  console.log(`  saved ${relative(process.cwd(), out)}   (bun sim view -> Launcher design)`);
}

function printComparison(cs: Comparison[]): void {
  for (const c of cs) {
    const o = c.obs;
    const label = o.name ?? `${o.element} ${o.tps} ticks/s ${c.kind}${o.from ? ` from ${o.from}` : ""}`;
    console.log(`  ${label.padEnd(44)} real ${c.real.toFixed(2).padStart(7)} ${c.unit.padEnd(3)} sim ${c.sim.toFixed(2).padStart(7)}   ${c.z >= 0 ? "+" : ""}${c.z.toFixed(1)} sigma`);
  }
}

async function calibrateCmd(sub: "compare" | "fit", args: string[]): Promise<void> {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: { n: { type: "string" }, params: { type: "string" }, "max-evals": { type: "string" } } });
  if (positionals.length < 2) die(`usage: bun sim launcher ${sub} <design> <observations.yaml>`);
  const loaded = loadDesign(positionals[0]!);
  const obs = loadObservations(positionals[1]!);
  if (sub === "compare") {
    console.log(`${loaded.design.name} vs ${positionals[1]} (calibration ${JSON.stringify(loaded.design.calibration ?? {})})`);
    printComparison(compare(buildModel(loaded), obs, Number(values.n ?? 16)));
    return;
  }
  const params = values.params?.split(",").map((s) => s.trim()) as FitParam[] | undefined;
  for (const p of params ?? []) if (!FIT_PARAMS.includes(p)) die(`--params: one of ${FIT_PARAMS.join(", ")}`);
  const r = fit(loaded, obs, { params, n: values.n ? Number(values.n) : undefined, maxEvals: values["max-evals"] ? Number(values["max-evals"]) : undefined, onEval: (k, f) => process.stderr.isTTY && process.stderr.write(`\r  trial ${k}: rms ${f.toFixed(2)} sigma   `) });
  if (process.stderr.isTTY) process.stderr.write("\n");
  console.log("before:");
  printComparison(r.before);
  console.log("after:");
  printComparison(r.after);
  console.log(`rms ${r.rmsBefore.toFixed(2)} -> ${r.rmsAfter.toFixed(2)} sigma (${r.evals} trials). Put this in ${relative(process.cwd(), loaded.path)}:`);
  console.log(`calibration: { ${Object.entries(r.calibration).map(([k, v]) => `${k}: ${v}`).join(", ")} }`);
}
