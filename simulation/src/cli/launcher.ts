/**
 * `bun sim launcher ...`: the launcher design simulator (doc/simulation/LAUNCHER-SIM.md).
 *
 *   launcher list                                  designs in configs/launchers
 *   launcher info <design>                         parts, materials, masses, wheels, feed, warnings
 *   launcher materials                             the material library
 *   launcher shoot <design> [--tps 1300] [--element pollen] [--from red-hive | --distance 40]
 *                                                  one shot, in detail
 *   launcher sweep <design> [--speeds 1000:1600:50] [--n 100] [--element pollen]
 *                  [--from red-hive | --distance 40 [--lateral 0]] [--burst 1] [--workers K] [--seed 1]
 *                                                  success rate against flywheel speed -> runs/launcher/*.json
 *   launcher compare <design> <observations.yaml>  simulation vs measurements of the real launcher
 *   launcher fit <design> <observations.yaml> [--params stiffness,wheelFriction]
 *                                                  fit the calibration multipliers to the measurements
 *   launcher export-cad <design> --out file.glb    the design's geometry as GLB (e.g. generated geometry)
 */
import { parseArgs } from "node:util";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { listDesigns, loadDesign } from "../launcher/design.ts";
import { buildModel, describeModel, surfaceSpeed } from "../launcher/model.ts";
import { cloneDrive, makeBattery, makeDrive, resolvePlacement, sampleShotVariation, simulateShot, spinUp, NO_VARIATION, type Placement } from "../launcher/shot.ts";
import { parseSpeeds, type SweepResult } from "../launcher/sweep.ts";
import { sweepParallel } from "../launcher/parallel.ts";
import { compare, fit, loadObservations, FIT_PARAMS, type Comparison, type FitParam } from "../launcher/calibrate.ts";
import { MATERIALS } from "../physics/materials.ts";
import { toGlb } from "../cad/load.ts";
import { Rng } from "../sim/rng.ts";
import { SIM_ROOT } from "../sim/run.ts";

export const LAUNCHER_RUNS = join(SIM_ROOT, "runs", "launcher");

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
} as const;

function placementFrom(v: { from?: string; distance?: string; lateral?: string; alliance?: string; aim?: string }): Placement {
  if (v.distance !== undefined) {
    const d = Number(v.distance);
    if (!(d > 0)) die(`--distance: inches from the raised CELL's opening, e.g. 40`);
    return { alliance: v.alliance === "blue" ? "blue" : "red", distanceIn: d, lateralIn: Number(v.lateral ?? 0), aim: v.aim === "robot" ? "robot" : "launcher" };
  }
  return { start: v.from ?? "red-hive" };
}

export function placementLabel(p: Placement): string {
  return "start" in p ? p.start : `${p.distanceIn} in from the ${p.alliance} CELL${p.lateralIn ? `, ${p.lateralIn} in left` : ""}`;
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
        console.log(describeModel(buildModel(rest[0])));
        return;
      }
      case "shoot":
        return shoot(rest);
      case "sweep":
        return sweepCmd(rest);
      case "compare":
      case "fit":
        return calibrateCmd(sub, rest);
      case "export-cad": {
        const { values, positionals } = parseArgs({ args: rest, allowPositionals: true, options: { out: { type: "string" } } });
        if (!positionals[0] || !values.out) die("usage: bun sim launcher export-cad <design> --out file.glb");
        const mdl = buildModel(positionals[0]);
        writeFileSync(values.out, toGlb(mdl.parts.map((p) => p.mesh)));
        console.log(`wrote ${values.out} (${mdl.parts.length} parts, robot frame, metres)`);
        return;
      }
      default:
        console.log("usage: bun sim launcher list | info | materials | shoot | sweep | compare | fit | export-cad   (see src/cli/launcher.ts)");
        if (sub) process.exit(1);
    }
  } catch (e) {
    die((e as Error).message);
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
  const placement = placementFrom(values);
  const pose = resolvePlacement(mdl, placement);
  const battery = makeBattery(mdl);
  const drives = mdl.wheels.map((w) => makeDrive(w, tps));
  const spin = spinUp(drives, battery);
  const variation = values["no-variation"] ? NO_VARIATION : sampleShotVariation(mdl, new Rng(Number(values.seed ?? 1)));
  const t0 = performance.now();
  const r = simulateShot(mdl, { element, pose, drives: drives.map(cloneDrive), battery, variation, recoverS: 1.5 });
  const w = mdl.wheels[0]!;
  console.log(`${mdl.design.name}: ${element} at ${tps} ticks/s (wheel ${((tps / w.motor.ticksPerRev) * 60 * w.ratio).toFixed(0)} rpm, surface ${surfaceSpeed(w, tps).toFixed(2)} m/s), from ${placementLabel(placement)}`);
  console.log(`  spin-up ${spin.toFixed(2)} s; outcome: ${r.outcome.toUpperCase()}`);
  if (r.exit) {
    const e = r.exit;
    console.log(`  exit: ${e.speed.toFixed(2)} m/s at ${e.elevationDeg.toFixed(1)} deg up, ${e.yawDeg.toFixed(1)} deg yaw, from ${(e.pos.z / 0.0254).toFixed(1)} in high; ${e.backspinRpm >= 0 ? "backspin" : "topspin"} ${Math.abs(e.backspinRpm).toFixed(0)} rpm`);
    console.log(`  in the launcher ${(r.timeInLauncherS * 1000).toFixed(0)} ms, peak squeeze ${r.peakSqueezeN.toFixed(0)} N; flight ${r.flightS.toFixed(2)} s${r.entrySpeed !== null ? `, entered the CELL at ${r.entrySpeed.toFixed(2)} m/s` : ""}`);
  }
  console.log(`  flywheel: ${r.wheel.atFeedTps} ticks/s at the feed, low ${r.wheel.minTps} (-${r.wheel.dropPct.toFixed(1)} %), back within 2 % after ${r.wheel.recoverS === null ? "> 1.5" : r.wheel.recoverS.toFixed(2)} s`);
  console.log(`  (${(performance.now() - t0).toFixed(0)} ms)`);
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
  if (r.profile) console.log(`  for the match simulator (robot config launcher): exitEfficiency ${r.profile.exitEfficiency}, hoodAngleDeg ${r.profile.hoodAngleDeg}, spread { speedPct: ${r.profile.spread.speedPct}, angleDeg: ${r.profile.spread.angleDeg} }, speedDropPerShot ${r.profile.speedDropPerShot}`);
  for (const w of r.warnings) console.log(`  warning: ${w}`);
  console.log(`  ${r.elapsedS} s`);
}

async function sweepCmd(args: string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: { speeds: { type: "string", default: "1000:1600:50" }, n: { type: "string", default: "100" }, element: { type: "string" }, burst: { type: "string", default: "1" }, workers: { type: "string" }, seed: { type: "string", default: "1" }, out: { type: "string" }, ...placementOptions },
  });
  if (!positionals[0]) die("usage: bun sim launcher sweep <design> [--speeds 1000:1600:50] [--n 100] [--from red-hive | --distance 40]");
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
      burst: Number(values.burst),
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
  mkdirSync(LAUNCHER_RUNS, { recursive: true });
  const out = values.out ?? join(LAUNCHER_RUNS, `${r.design}-${element}-${new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19)}.json`);
  writeFileSync(out, JSON.stringify({ ...r, createdAt: new Date().toISOString() }));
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
