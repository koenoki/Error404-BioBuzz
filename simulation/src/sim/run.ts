/**
 * Runs one OpMode for one match: translate (cached by source hash), load the generated module,
 * attach the simulated SDK to a Simulation, drive the OpMode lifecycle, and finish the match.
 */
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { translate, mapStack, type TranslateResult } from "../translator/translate.ts";
import { setHost } from "../sdk/host.ts";
import { OpMode, LinearOpMode } from "../sdk/opmode.ts";
import { Simulation, type MatchResult, type SimOptions } from "./simulation.ts";
import type { RobotConfig } from "../robot/config.ts";
import type { Scenario } from "./scenario.ts";
import type { Replay } from "../replay/format.ts";
import { isSimSignal } from "../translator/runtime.ts";
import { installPedro, pedroRoots } from "../libs/pedro.ts";
import { codeVersion, robotConfigHash, simVersion, storeSource, type CodeVersion } from "../history/version.ts";

export const SIM_ROOT = resolve(import.meta.dir, "../..");
export const REPO_ROOT = resolve(SIM_ROOT, "..");
export const TEAMCODE_ROOT = join(REPO_ROOT, "TeamCode/src/main/java");

export interface CompiledOpMode {
  entry: string;
  module: string;
  exportName: string;
  /** OpMode metadata from annotations. */
  meta: { kind: "autonomous" | "teleop" | "none"; name: string; group: string; disabled: boolean };
  ctor: new () => OpMode;
  /** The Java it was translated from (src/history/version.ts); a copy is kept in runs/sources/. */
  version: CodeVersion;
}

/** Hash of every .java file under the roots (translation cache key). */
function sourceHash(roots: string[], extra: string): string {
  const h = createHash("sha256");
  h.update(extra);
  const walk = (d: string) => {
    for (const f of readdirSync(d).sort()) {
      const p = join(d, f);
      const st = statSync(p);
      if (st.isDirectory()) walk(p);
      else if (f.endsWith(".java")) {
        h.update(p);
        h.update(readFileSync(p));
      }
    }
  };
  for (const r of roots) if (existsSync(r)) walk(r);
  return h.digest("hex").slice(0, 16);
}

const translatorHash = (() => {
  const h = createHash("sha256");
  for (const f of ["emit.ts", "model.ts", "runtime.ts", "types.ts", "translate.ts"]) h.update(readFileSync(join(SIM_ROOT, "src/translator", f)));
  h.update(readFileSync(join(SIM_ROOT, "src/sdk/api.ts")));
  return h.digest("hex").slice(0, 8);
})();

export class TranslationFailed extends Error {
  constructor(readonly result: TranslateResult) {
    super(`translation failed:\n${result.errors.map((e) => "  " + e.format()).join("\n")}`);
  }
}

let pedroWarned = false;

/**
 * Library source roots searched after the code's own: Pedro Pathing (installed on first use; see
 * src/libs/pedro.ts). Without network on first use, code that doesn't use Pedro still runs.
 */
export async function libraryRoots(): Promise<string[]> {
  const ready = pedroRoots();
  if (ready) return ready;
  try {
    return await installPedro((s) => console.error(s));
  } catch (e) {
    if (!pedroWarned) console.error(`warning: Pedro Pathing is not available (${(e as Error).message}); OpModes that use it will not translate`);
    pedroWarned = true;
    return [];
  }
}

/** Translates and imports an OpMode. Generated code goes to simulation/generated/<hash>/. */
export async function compileOpMode(entry: string, codeRoots: string[] = [TEAMCODE_ROOT]): Promise<CompiledOpMode> {
  const roots = [...codeRoots, ...(await libraryRoots())];
  const key = sourceHash(roots, entry + translatorHash);
  const outDir = join(SIM_ROOT, "generated", key);
  const res = await translate({ roots, entry, outDir });
  if (!res.ok) throw new TranslationFailed(res);
  const mod = await import(res.entryModule);
  const ctor = mod[res.entryExport];
  if (typeof ctor !== "function") throw new Error(`generated module ${res.entryModule} has no export ${res.entryExport}`);
  const m = ctor.__opmode ?? {};
  const version = codeVersion(
    res.units.map((u) => u.javaPath),
    codeRoots,
  );
  storeSource(version);
  return {
    entry,
    module: res.entryModule,
    exportName: res.entryExport,
    meta: { kind: m.kind ?? "none", name: m.name ?? res.entryExport, group: m.group ?? "", disabled: !!m.disabled },
    ctor,
    version,
  };
}

export interface MatchRun {
  result: MatchResult;
  replay: Replay | null;
  /** Wall-clock seconds spent. */
  wallS: number;
  sim: Simulation;
}

/**
 * Runs one match. The OpMode instance is constructed fresh (static fields of translated classes
 * persist between matches in one process, as they would between OpMode runs on a robot).
 */
export async function runMatch(op: CompiledOpMode, robot: RobotConfig, scenario: Scenario, opts: SimOptions & { keepSim?: boolean } = {}): Promise<MatchRun> {
  const t0 = performance.now();
  const sim = await Simulation.create(robot, scenario, opts);
  setHost(sim);
  let error: unknown = null;
  try {
    const inst = new op.ctor();
    (inst as any).$ctor?.();
    inst.$attach();
    sim.attachGamepads(inst.gamepad1, inst.gamepad2);
    if (inst instanceof LinearOpMode) inst.runOpMode();
    else runIterative(sim, inst);
  } catch (e) {
    error = e;
  }
  if (error && !isSimSignal(error) && error instanceof Error && error.stack) error.stack = await mapStack(error.stack);
  sim.codeFinished(error);
  sim.finishMatch();
  setHost(null);
  const result = sim.result();
  const replay = opts.record === false ? null : sim.replay({ opmode: op.meta.name, javaClass: op.entry });
  if (replay && op.version) {
    const { id, commit, dirty } = op.version;
    replay.meta.code = { version: id, commit, dirty };
    replay.meta.simSha = simVersion();
    replay.meta.robotSha = robotConfigHash(robot);
  }
  const wallS = (performance.now() - t0) / 1000;
  if (!opts.keepSim) sim.free();
  return { result, replay, wallS, sim };
}

/** Iterative OpMode lifecycle, as the SDK's event loop drives it (~every 5 ms plus code time). */
function runIterative(sim: Simulation, op: OpMode): void {
  const tick = () => {
    op.time = op.getRuntime();
    sim.charge(0.002);
  };
  op.init();
  op.telemetry.update();
  // INIT is over when init() returns; the driver presses START initWaitS later, while init_loop() runs
  sim.markInitDone();
  while (!sim.started) {
    tick();
    op.init_loop();
    op.telemetry.update();
  }
  op.start();
  while (!sim.stopRequested && !op.stopRequestedByCode) {
    tick();
    sim.noteLoop();
    op.loop();
    op.telemetry.update();
  }
  op.stop();
}
