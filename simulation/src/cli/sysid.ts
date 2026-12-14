/**
 * `bun sim sysid ...`: system identification (Phase 2 calibration).
 *
 *   sysid run [--robot R] [--out file.csv]          run TeamCode's SimSysId in the simulator (open floor)
 *   sysid fit <log.csv> [--robot R] [--out file]    fit the robot model to a log; writes <robot>.fitted.yaml
 *   sysid overlay <log.csv> [--robot R]             replay a log in the simulator; sim vs real, test by test
 *   shots fit <shots.yaml> [--robot R] [--out file]  launcher exit efficiency and spread from measured shots
 */
import { parseArgs } from "node:util";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative } from "node:path";
import { compileOpMode, runMatch, SIM_ROOT } from "../sim/run.ts";
import type { LaunchState } from "../sim/simulation.ts";
import { loadRobotConfig, mergeConfig, type LauncherConfig } from "../robot/config.ts";
import { fitShots, readShotFile } from "../calib/shots.ts";
import { fitHitRate } from "../calib/hitrate.ts";
import { resolveOpModeSpec } from "../sim/opmodes.ts";
import { defaultStartFor, resolveStart } from "../sim/starts.ts";
import { defaultScenario } from "../sim/scenario.ts";
import { slug, writeReplay } from "../replay/io.ts";
import { readSysIdLog } from "../calib/log.ts";
import { fitSysId, fittedOverlay, type FitReport, type SegmentReport } from "../calib/fit.ts";
import { DEFAULT_TOLERANCE, overlayLog } from "../calib/overlay.ts";

export const SYSID_OPMODE = "org.firstinspires.ftc.teamcode.sysid.SimSysId";
const ROBOTS = join(SIM_ROOT, "configs/robots");
const RUNS = join(SIM_ROOT, "runs");

function die(msg: string): never {
  console.error(msg);
  process.exit(1);
}

/** A robot config path, or a name under configs/robots ("starter-bot", "starter-bot.fitted"). */
export function robotPath(spec: string | undefined): string {
  if (!spec) return join(ROBOTS, "starter-bot.yaml");
  if (existsSync(spec)) return spec;
  const p = join(ROBOTS, spec.endsWith(".yaml") ? spec : `${spec}.yaml`);
  if (!existsSync(p)) die(`no robot config ${spec} (looked for ${relative(process.cwd(), p)})`);
  return p;
}

const stamp = () => new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
const rel = (p: string) => relative(process.cwd(), p) || p;

export async function cmdSysid(args: string[]): Promise<void> {
  const [sub, ...rest] = args;
  switch (sub) {
    case "run":
      return sysidRun(rest);
    case "fit":
      return sysidFit(rest);
    case "overlay":
      return sysidOverlay(rest);
    default:
      die("usage: bun sim sysid run|fit|overlay ...  (see doc/simulation/CALIBRATION.md)");
  }
}

async function sysidRun(args: string[]): Promise<void> {
  const { values } = parseArgs({ args, options: { robot: { type: "string" }, out: { type: "string" }, "no-replay": { type: "boolean", default: false } } });
  const file = robotPath(values.robot);
  const robot = loadRobotConfig(file);
  const op = await compileOpMode(SYSID_OPMODE);
  const scenario = { ...defaultScenario({ alliance: "red", xIn: 0, yIn: 0, heading: 0 }, 1), id: "open-floor", initWaitS: 0.5 };
  const r = await runMatch(op, robot, scenario, { environment: "open", maxS: 240, record: !values["no-replay"] });
  if (r.result.crashed) die(`SimSysId crashed:\n${r.result.crashed}`);
  const logs = [...r.sim.files.files].filter(([p]) => p.startsWith("/sdcard/FIRST/sysid/"));
  if (!logs.length) die("SimSysId wrote no log");
  const [, text] = logs[logs.length - 1]!;
  const out = values.out ?? join(RUNS, "sysid", `${slug(robot.name)}_${stamp()}.csv`);
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, text);
  console.log(`SimSysId on ${robot.name}: ${text.split("\n").filter((l) => l && !l.startsWith("#")).length - 1} loops, ${r.wallS.toFixed(1)} s wall time`);
  console.log(`  log: ${rel(out)}`);
  if (r.replay) {
    const rp = join(RUNS, `${stamp()}_SimSysId_${slug(robot.name)}.replay.json.gz`);
    writeReplay(rp, r.replay);
    console.log(`  replay: ${rel(rp)}`);
  }
}

async function sysidFit(args: string[]): Promise<void> {
  const { positionals, values } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      robot: { type: "string" },
      out: { type: "string" },
      "no-drive": { type: "boolean", default: false },
      "no-launchers": { type: "boolean", default: false },
      "max-evals": { type: "string" },
      json: { type: "boolean", default: false },
    },
  });
  if (!positionals[0]) die("usage: bun sim sysid fit <log.csv> [--robot R] [--out file.yaml] [--no-drive] [--no-launchers]");
  const file = robotPath(values.robot);
  const robot = loadRobotConfig(file);
  const log = readSysIdLog(positionals[0]);
  const t0 = performance.now();
  let lastStage = "";
  const report = fitSysId(robot, log, {
    drive: !values["no-drive"],
    launchers: !values["no-launchers"],
    maxEvals: values["max-evals"] ? Number(values["max-evals"]) : undefined,
    progress: values.json
      ? undefined
      : (stage, evals) => {
          if (stage !== lastStage) process.stdout.write(`${lastStage ? "\n" : ""}fitting ${stage} `);
          lastStage = stage;
          if (evals % 100 === 0) process.stdout.write(".");
        },
  });
  if (!values.json) process.stdout.write("\n");
  const base = basename(file).replace(/\.yaml$/, "");
  const out = values.out ?? join(dirname(file), `${base.replace(/\.fitted$/, "")}.fitted.yaml`);
  const parentRel = relative(dirname(out), file) || basename(file);
  if (out === file) die("--out would overwrite the robot config being fitted");
  const overlay = fittedOverlay(report, parentRel.startsWith(".") ? parentRel : `./${parentRel}`, basename(log.file));
  writeFileSync(out, `# Fitted by \`bun sim sysid fit\` from ${basename(log.file)} on ${new Date().toISOString().slice(0, 10)}.\n# Only fitted values are here; everything else comes from the config it extends.\n` + Bun.YAML.stringify(overlay, null, 2) + "\n");
  if (values.json) {
    const { fitted: _f, ...rest } = report;
    console.log(JSON.stringify({ ...rest, out }, null, 2));
    return;
  }
  printFit(report, (performance.now() - t0) / 1000);
  console.log(`\nfitted config: ${rel(out)}   (use it with --robot ${basename(out).replace(/\.yaml$/, "")})`);
}

const num = (v: number) => (Math.abs(v) >= 1000 || (Math.abs(v) < 0.01 && v !== 0) ? v.toPrecision(3) : v.toFixed(Math.abs(v) >= 10 ? 1 : 3));

function table(rows: string[][]): string {
  const w = rows[0]!.map((_, c) => Math.max(...rows.map((r) => r[c]!.length)));
  return rows.map((r) => "  " + r.map((s, c) => (c === 0 ? s.padEnd(w[c]!) : s.padStart(w[c]!))).join("  ")).join("\n");
}

function printFit(r: FitReport, wallS: number): void {
  console.log(`System identification: ${basename(r.log)} -> robot ${r.robot}  (${wallS.toFixed(1)} s)`);
  if (r.drive) {
    const d = r.drive;
    console.log(`\nDrivetrain (${d.evals} playbacks; motion measured by ${d.reference})`);
    console.log(table([["parameter", "before", "fitted", "sensitivity"], ...d.params.map((p) => [p.key, num(p.before), num(p.after), p.weak ? `${p.sensitivity.toFixed(3)} weak` : p.sensitivity.toFixed(2)])]));
    const row = (label: string, x: typeof d.before) => [label, `${x.wheelRms.toFixed(0)} ticks/s`, x.rateRms === null ? "-" : `${((x.rateRms * 180) / Math.PI).toFixed(1)} deg/s`, x.speedRms === null ? "-" : `${(x.speedRms / 0.0254).toFixed(1)} in/s`];
    console.log(`\n  RMS error`);
    console.log(table([["", "wheel speed", "yaw rate", "chassis speed"], row("before", d.before), row("fitted", d.after), ...(d.check ? [row("check tests (not fitted)", d.check)] : [])]));
    console.log(`\n  Motion per test (in, in, deg; robot frame at the test's start)`);
    console.log(segTable(d.segments.filter((s) => !s.name.endsWith("_rest"))));
  }
  for (const l of r.launchers) {
    console.log(`\nLauncher ${l.motor} (${l.evals} playbacks): RMS flywheel error ${l.rmsBefore.toFixed(0)} -> ${l.rmsAfter.toFixed(0)} ticks/s`);
    console.log(table([["parameter", "before", "fitted", "sensitivity"], ...l.params.map((p) => [p.key, num(p.before), num(p.after), p.weak ? `${p.sensitivity.toFixed(3)} weak` : p.sensitivity.toFixed(2)])]));
  }
  if (r.battery) console.log(`\nBattery: internal resistance ${(r.battery.internalOhm * 1000).toFixed(0)} mOhm, open-circuit ${r.battery.openCircuitV.toFixed(2)} V (RMS error ${(r.battery.rmsV * 1000).toFixed(0)} mV)`);
  for (const w of r.warnings) console.log(`\nwarning: ${w}`);
}

function segTable(segs: (SegmentReport & { pass?: boolean })[]): string {
  const f = (m: { dx: number; dy: number; dh: number }) => `${m.dx.toFixed(1)}, ${m.dy.toFixed(1)}, ${m.dh.toFixed(1)}`;
  return table([
    ["test", "real", "sim", "pos err (in)", "heading err (deg)", ...(segs.some((s) => s.pass !== undefined) ? ["ok"] : [])],
    ...segs.map((s) => [s.name + (s.check ? " *" : ""), f(s.real), f(s.sim), s.posErr.toFixed(2), s.headErr.toFixed(2), ...(s.pass === undefined ? [] : [s.pass ? "yes" : "NO"])]),
  ]);
}

async function sysidOverlay(args: string[]): Promise<void> {
  const { positionals, values } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      robot: { type: "string" },
      out: { type: "string" },
      "tol-in": { type: "string" },
      "tol-deg": { type: "string" },
      "tol-pct": { type: "string" },
      json: { type: "boolean", default: false },
    },
  });
  if (!positionals[0]) die("usage: bun sim sysid overlay <log.csv> [--robot R] [--tol-in 2] [--tol-deg 3] [--tol-pct 10] [--out file]");
  const robot = loadRobotConfig(robotPath(values.robot));
  const log = readSysIdLog(positionals[0]);
  const tol = {
    in: values["tol-in"] ? Number(values["tol-in"]) : DEFAULT_TOLERANCE.in,
    deg: values["tol-deg"] ? Number(values["tol-deg"]) : DEFAULT_TOLERANCE.deg,
    pct: values["tol-pct"] ? Number(values["tol-pct"]) : DEFAULT_TOLERANCE.pct,
  };
  const res = await overlayLog(robot, log, tol);
  const out = values.out ?? join(RUNS, `${stamp()}_overlay_${slug(basename(log.file).replace(/\.csv$/, ""))}_${slug(robot.name)}.replay.json.gz`);
  writeReplay(out, res.replay);
  if (values.json) {
    const { replay: _r, ...rest } = res;
    console.log(JSON.stringify({ ...rest, replay: out }, null, 2));
    return;
  }
  console.log(`Sim vs real: ${basename(log.file)} on robot ${robot.name}  (${res.wallS.toFixed(1)} s)`);
  console.log(`  motion measured by ${res.reference}`);
  console.log(`  tolerance per test: position max(${tol.in} in, ${tol.pct}%), heading max(${tol.deg} deg, ${tol.pct}%)\n`);
  console.log(segTable(res.segments.filter((s) => !s.name.endsWith("_rest"))));
  console.log("");
  for (const f of res.flywheels) console.log(`  flywheel ${f.launcher}: RMS speed error ${f.rms.toFixed(0)} ticks/s`);
  console.log(`  battery: RMS voltage error ${(res.batteryRms * 1000).toFixed(0)} mV`);
  const moving = res.segments.filter((s) => !s.name.endsWith("_rest"));
  console.log(`\n  ${moving.filter((s) => s.pass).length}/${moving.length} tests within tolerance: ${res.pass ? "PASS" : "FAIL"}   (* = check test, not used by the fit)`);
  console.log(`  replay: ${rel(out)}   (bun sim view)`);
}

/** Fitted-config file for a robot config file: <name>.fitted.yaml next to it. */
function fittedPathFor(file: string): string {
  return join(dirname(file), `${basename(file).replace(/\.yaml$/, "").replace(/\.fitted$/, "")}.fitted.yaml`);
}

const SHOTS_USAGE = `usage: bun sim shots fit <shots.yaml> [--robot R] [--out file.yaml]
       bun sim shots rate <OpMode> --rate 0.7 [--launcher pollen] [--fit efficiency|angle] [--like pollen --velocity-ratio 1250/1225] [--start name] [--robot R] [--out file.yaml]
         --fit angle      fit the launch angle and keep the configured efficiency (a launcher whose exit speed is set by its design)
         --like L         the OpMode fires only launcher L: fly this launcher's shots from the same moments, at L's flywheel speed x the ratio`;

export async function cmdShots(args: string[]): Promise<void> {
  const [sub, ...rest] = args;
  if (sub === "rate") return cmdShotsRate(rest);
  if (sub !== "fit") die(SHOTS_USAGE);
  const { positionals, values } = parseArgs({ args: rest, allowPositionals: true, options: { robot: { type: "string" }, out: { type: "string" }, json: { type: "boolean", default: false } } });
  if (!positionals[0]) die("usage: bun sim shots fit <shots.yaml> [--robot R] [--out file.yaml]");
  const file = robotPath(values.robot);
  const robot = loadRobotConfig(file);
  const fit = fitShots(robot, readShotFile(positionals[0]));
  // merge into the fitted overlay (create it if needed)
  const out = values.out ?? fittedPathFor(file);
  // an existing fitted overlay (e.g. from sysid fit) is extended; otherwise a new one extends the given config
  let existing: Record<string, unknown>;
  if (existsSync(out)) existing = Bun.YAML.parse(readFileSync(out, "utf8")) as Record<string, unknown>;
  else {
    const parentRel = relative(dirname(out), file) || basename(file);
    existing = { extends: parentRel.startsWith(".") ? parentRel : `./${parentRel}`, name: `${robot.name}-fitted` };
  }
  const r3 = (v: number) => Number(v.toPrecision(3));
  const patch = {
    launchers: [{ name: fit.launcher, exitEfficiency: r3(fit.exitEfficiency), spread: { speedPct: r3(fit.speedPct), angleDeg: r3(fit.angleDeg) } }],
    calibration: { shots: { [fit.launcher]: { file: basename(positionals[0]), n: fit.n, fittedAt: new Date().toISOString(), warnings: fit.warnings } } },
  };
  const merged = mergeConfig(existing, patch);
  writeFileSync(out, `# Fitted by \`bun sim sysid fit\` / \`bun sim shots fit\`. Only fitted values are here; everything else comes from the config it extends.\n` + Bun.YAML.stringify(merged, null, 2) + "\n");
  if (values.json) {
    console.log(JSON.stringify({ ...fit, out }, null, 2));
    return;
  }
  console.log(`Shots: ${fit.n} for launcher ${fit.launcher} (robot ${robot.name})`);
  console.log(table([["velocity", "distance (in)", "lateral (in)", "exit speed (m/s)", "efficiency"], ...fit.shots.map((s) => [String(s.velocity), s.distanceIn.toFixed(1), s.lateralIn === undefined ? "-" : s.lateralIn.toFixed(1), s.exitSpeed.toFixed(2), s.efficiency.toFixed(3)])]));
  console.log(`\n  exitEfficiency  ${fit.before.exitEfficiency.toFixed(3)} -> ${fit.exitEfficiency.toFixed(3)}`);
  console.log(`  spread.speedPct ${fit.before.speedPct.toFixed(2)} -> ${fit.speedPct.toFixed(2)}`);
  console.log(`  spread.angleDeg ${fit.before.angleDeg.toFixed(2)} -> ${fit.angleDeg.toFixed(2)}`);
  for (const w of fit.warnings) console.log(`\nwarning: ${w}`);
  console.log(`\nfitted config: ${rel(out)}`);
}

/**
 * `bun sim shots rate`: launcher efficiency and spread from a reported hit rate (src/calib/hitrate.ts).
 * Runs the OpMode once from its start, then fits the launcher so its shots score at that rate.
 */
async function cmdShotsRate(args: string[]): Promise<void> {
  const { positionals, values } = parseArgs({
    args,
    allowPositionals: true,
    options: { rate: { type: "string" }, launcher: { type: "string" }, fit: { type: "string", default: "efficiency" }, like: { type: "string" }, "velocity-ratio": { type: "string" }, start: { type: "string" }, robot: { type: "string" }, seed: { type: "string", default: "1" }, out: { type: "string" }, json: { type: "boolean", default: false } },
  });
  if (!positionals[0] || !values.rate) die(SHOTS_USAGE);
  let target = Number(values.rate.replace(/%$/, ""));
  if (values.rate.endsWith("%") || target > 1) target /= 100;
  const file = robotPath(values.robot);
  const robot = loadRobotConfig(file);
  const { fqn, roots } = resolveOpModeSpec(positionals[0]);
  const startName = values.start ?? defaultStartFor(fqn) ?? "red-pos1";
  const scenario = defaultScenario(resolveStart(startName), Number(values.seed));
  scenario.id = `${startName}-s${values.seed}`;
  const op = await compileOpMode(fqn, roots);
  const run = await runMatch(op, robot, scenario, { record: false, keepSim: true });
  let launches = [...run.sim.launches];
  run.sim.free();
  const free = values.fit === "angle" ? "angle" : values.fit === "efficiency" ? "efficiency" : die(`--fit ${values.fit}: expected efficiency or angle`);
  const names = [...new Set(launches.map((s) => s.launcher))];
  const name = values.launcher ?? (names.length === 1 ? names[0] : undefined);
  if (!name) die(names.length === 0 ? `${fqn} fired no shots from ${startName}: nothing to calibrate` : `${fqn} uses launchers ${names.join(", ")}: pick one with --launcher`);
  const l = robot.launchers?.find((x) => x.name === name);
  if (!l) die(`robot ${robot.name} has no launcher "${name}"`);
  if (values.like) {
    const src = robot.launchers?.find((x) => x.name === values.like);
    if (!src) die(`robot ${robot.name} has no launcher "${values.like}"`);
    const [num, den] = (values["velocity-ratio"] ?? "1").split("/").map(Number);
    const ratio = (num ?? 1) / (den ?? 1);
    launches = likeLaunches(launches, src, l, ratio);
    if (launches.length === 0) die(`${fqn} fired no shots from launcher ${src.name}`);
  }
  const fit = fitHitRate(l, launches, target, { alliance: scenario.start.alliance, hiveUp: scenario.hiveUp }, free);
  const r3 = (v: number) => Number(v.toPrecision(3));
  let out: string | null = null;
  if (values.out) {
    out = values.out;
    let existing: Record<string, unknown>;
    if (existsSync(out)) existing = Bun.YAML.parse(readFileSync(out, "utf8")) as Record<string, unknown>;
    else {
      const parentRel = relative(dirname(out), file) || basename(file);
      existing = { extends: parentRel.startsWith(".") ? parentRel : `./${parentRel}`, name: `${robot.name}-fitted` };
    }
    const patch = {
      launchers: [{ name: l.name, exitEfficiency: r3(fit.after.exitEfficiency), hoodAngleDeg: r3(fit.after.hoodAngleDeg!), spread: { speedPct: r3(fit.after.speedPct), angleDeg: r3(fit.after.angleDeg) } }],
      calibration: { hitRate: { [l.name]: { opmode: fqn, start: startName, rate: target, shots: fit.launches, fittedAt: new Date().toISOString(), warnings: fit.warnings } } },
    };
    writeFileSync(out, `# Fitted by \`bun sim shots rate\`. Only fitted values are here; everything else comes from the config it extends.\n` + Bun.YAML.stringify(mergeConfig(existing, patch), null, 2) + "\n");
  }
  if (values.json) {
    console.log(JSON.stringify({ opmode: fqn, start: startName, ...fit, out }, null, 2));
    return;
  }
  const pct = (v: number) => `${(v * 100).toFixed(0)}%`;
  console.log(`Hit rate: ${fqn.replace("org.firstinspires.ftc.teamcode.", "")} from ${startName}, launcher ${l.name}, ${fit.launches} shots in the match`);
  console.log(`  target ${pct(target)}; scores now ${pct(fit.before.rate)}; with no spread at best ${pct(fit.noSpreadRate)}`);
  console.log(`  ${pct(fit.retention)} of the balls that cross the opening stay in (CELL physics, ${fit.retentionSamples} flights${l.spin ? `, backspin ratio ${l.spin.backspinRatio}` : ", no spin"}): crossings fitted to ${pct(fit.crossingTarget)}`);
  console.log(`\n  exitEfficiency  ${fit.before.exitEfficiency.toFixed(3)} -> ${fit.after.exitEfficiency.toFixed(3)}`);
  console.log(`  hoodAngleDeg    ${fit.before.hoodAngleDeg!.toFixed(1)} -> ${fit.after.hoodAngleDeg!.toFixed(1)}`);
  console.log(`  spread.speedPct ${fit.before.speedPct.toFixed(2)} -> ${fit.after.speedPct.toFixed(2)}`);
  console.log(`  spread.angleDeg ${fit.before.angleDeg.toFixed(2)} -> ${fit.after.angleDeg.toFixed(2)}   (rate ${pct(fit.after.rate)})`);
  console.log(`\n  assumes the team tuned the flywheel velocity for this spot (shots centred on the opening)`);
  if (values.like) console.log(`  ${l.name}'s shots are ${values.like}'s, moved to ${l.name}'s exit, flywheel x ${values["velocity-ratio"] ?? "1"}`);
  for (const w of fit.warnings) console.log(`\nwarning: ${w}`);
  if (out) console.log(`\nfitted config: ${rel(out)}`);
  else console.log(`\n(pass --out <file.yaml> to write these as a fitted overlay, or copy them into the robot config)`);
}

/**
 * Shots launcher `to` would have fired at the moments `from` fired: the same robot pose and
 * velocity, `to`'s exit point, and `from`'s flywheel surface speed x ratio (e.g. 1250/1225 when
 * the code spins `to` at 1250 ticks/s and `from` at 1225, same motor and wheel).
 */
function likeLaunches(launches: LaunchState[], from: LauncherConfig, to: LauncherConfig, ratio: number): LaunchState[] {
  const IN = 0.0254;
  const out: LaunchState[] = [];
  for (const s of launches) {
    if (s.launcher !== from.name) continue;
    const c = Math.cos(s.heading);
    const n = Math.sin(s.heading);
    // robot centre on the floor, from `from`'s exit point
    const rx = s.x - (from.exit.xIn * IN * c - from.exit.yIn * IN * n);
    const ry = s.y - (from.exit.xIn * IN * n + from.exit.yIn * IN * c);
    out.push({
      ...s,
      launcher: to.name,
      surface: s.surface * ratio * (to.flywheelRadiusIn / from.flywheelRadiusIn),
      x: rx + to.exit.xIn * IN * c - to.exit.yIn * IN * n,
      y: ry + to.exit.xIn * IN * n + to.exit.yIn * IN * c,
      z: to.exit.zIn * IN,
    });
  }
  return out;
}
