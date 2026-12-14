/**
 * `bun sim pedro-tune [--robot R]`: runs the team's Pedro Pathing ForesightTuner
 * (TeamCode/.../pedro/procedures/ForesightTuner.java, every step back to back) on a simulated
 * robot in an open field, and prints the ForesightConfig it produces.
 *
 * The tuner needs Pedro's `tuning` library, which the simulator does not fetch: src/libs/pedro-tuning
 * stands in for it (every input takes its default, each step runs inside one OpMode).
 * The localizer and drivetrain come from TeamCode/.../pedro/Constants.java.
 */
import { join } from "node:path";
import { parseArgs } from "node:util";
import { loadRobotConfig } from "../robot/config.ts";
import { defaultScenario } from "../sim/scenario.ts";
import { compileOpMode, runMatch, TEAMCODE_ROOT } from "../sim/run.ts";
import { robotPath } from "./sysid.ts";

export const PEDRO_TUNING_ROOT = join(import.meta.dir, "../libs/pedro-tuning");
const ENTRY = "org.firstinspires.ftc.teamcode.pedro.procedures.SimForesightTuner";

export async function runForesightTuner(robotFile: string, seed = 1): Promise<{ log: string[]; crashed: string | null }> {
  const robot = loadRobotConfig(robotFile);
  // the shim root first: its com.pedropathing.tuning stands in for the library TeamCode imports
  const op = await compileOpMode(ENTRY, [PEDRO_TUNING_ROOT, TEAMCODE_ROOT]);
  const r = await runMatch(op, robot, defaultScenario({ alliance: "red", xIn: 0, yIn: 0, heading: 0 }, seed), { environment: "open", maxS: 300 });
  return { log: r.replay!.log.map((l) => l.msg), crashed: r.result.crashed };
}

export async function cmdPedroTune(argv: string[]): Promise<void> {
  const { values } = parseArgs({ args: argv, options: { robot: { type: "string" }, seed: { type: "string", default: "1" } } });
  const file = robotPath(values.robot);
  console.log(`ForesightTuner on ${file} (open field; about a minute)...`);
  const { log, crashed } = await runForesightTuner(file, Number(values.seed));
  for (const l of log) console.log(l);
  if (crashed) {
    console.error(`crashed: ${crashed}`);
    process.exit(1);
  }
}
