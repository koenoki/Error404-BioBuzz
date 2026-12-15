/**
 * Run history: every single run (`bun sim run`, the match viewer's Simulate) is recorded in
 * runs/results.sqlite with the code version it ran, so runs can be listed by OpMode and version.
 * Batch runs are recorded by the batch itself.
 */
import { isAbsolute, join, relative } from "node:path";
import { ResultsDb } from "./db.ts";
import type { CompiledOpMode, MatchRun } from "../sim/run.ts";
import type { RobotConfig } from "../robot/config.ts";
import type { Scenario } from "../sim/scenario.ts";
import { robotConfigHash, simVersion } from "../history/version.ts";

export interface RecordedRun {
  op: CompiledOpMode;
  /** Bot name as in configs/robots (two-shooter-bot). */
  robotName: string;
  robot: RobotConfig;
  scenario: Scenario;
  startName: string;
  run: Pick<MatchRun, "result" | "wallS">;
  /** Replay file (absolute, or relative to runsDir), or null. */
  replay: string | null;
}

/** Records a single run; returns its id, or null (with a warning) if the database can't be written. */
export function recordRun(runsDir: string, r: RecordedRun): number | null {
  let db: ResultsDb | null = null;
  try {
    db = new ResultsDb(join(runsDir, "results.sqlite"));
    let replay = r.replay;
    if (replay && isAbsolute(replay)) {
      const rel = relative(runsDir, replay);
      replay = rel.startsWith("..") ? replay : rel;
    }
    return db.addMatchRun({
      fqn: r.op.entry,
      robot: r.robotName,
      robotSha: robotConfigHash(r.robot),
      codeVersion: r.op.version.id,
      commit: r.op.version.commit,
      dirty: r.op.version.dirty,
      simSha: simVersion(),
      scenarioId: r.scenario.id,
      startName: r.startName,
      seed: r.scenario.seed,
      wallS: r.run.wallS,
      replay,
      result: r.run.result,
    });
  } catch (e) {
    console.error(`warning: the run was not recorded in the run history: ${(e as Error).message}`);
    return null;
  } finally {
    db?.close();
  }
}
