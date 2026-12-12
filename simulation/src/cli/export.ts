/**
 * `bun sim export <variant> --as ClassName`: the winning variant as a reviewable branch (PLAN
 * phase 6). Every check must pass before anything is committed:
 *
 * 1. held-out promotion check against its base (R-O2);
 * 2. faithful-camera validation on training scenarios, when the OpMode uses the camera (R-V3);
 * 3. the exported TeamCode file translates against the base branch's TeamCode;
 * 4. one held-out scenario re-run from the exported file reproduces the variant's result exactly.
 *
 * Then the OpMode and its report are committed on a new branch (default auto/<ClassName>) from the
 * base branch, in a separate worktree. --push pushes it; --pr also opens a pull request whose body
 * holds the results and the on-robot checklist. Merging stays a human decision, after the robot
 * test (R-O2 step 7).
 */
import { parseArgs } from "node:util";
import { join } from "node:path";
import { compileOpMode, REPO_ROOT, runMatch } from "../sim/run.ts";
import { loadScenarioSet } from "../batch/scenarios.ts";
import { ResultsDb, type RunRow } from "../batch/db.ts";
import { writeToTeamCode } from "../batch/variants.ts";
import { defaultBase, preflight, publish, writeUnder } from "../batch/publish.ts";
import { DB_PATH, faithfulValidation, heldOutCheck, promotionReport, runOptions } from "./batch.ts";
import type { Summary } from "../batch/metrics.ts";

function die(msg: string, code = 1): never {
  console.error(msg);
  process.exit(code);
}

const f1 = (x: number) => (Number.isFinite(x) ? x.toFixed(1) : "-");
const pct = (x: number) => `${Math.round(x * 100)}%`;

/** True when the OpMode's source uses the webcam (VisionPortal / AprilTag processor). */
export function usesCamera(source: string): boolean {
  return /\b(VisionPortal|AprilTagProcessor|AprilTagDetection)\b/.test(source);
}

export async function cmdExport(args: string[]): Promise<void> {
  const { positionals, values } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      as: { type: "string" },
      name: { type: "string" },
      base: { type: "string" },
      branch: { type: "string" },
      baseline: { type: "string" },
      set: { type: "string", default: "heldout" },
      train: { type: "string", default: "train" },
      robot: { type: "string" },
      workers: { type: "string" },
      "validate-n": { type: "string", default: "8" },
      "no-validate": { type: "boolean", default: false },
      "dry-run": { type: "boolean", default: false },
      push: { type: "boolean", default: false },
      pr: { type: "boolean", default: false },
      draft: { type: "boolean", default: false },
      remote: { type: "string", default: "origin" },
    },
  });
  if (positionals.length !== 1 || !values.as)
    die('usage: bun sim export <variant> --as ClassName [--name "Display name"] [--base master] [--branch auto/ClassName] [--dry-run] [--push [--pr [--draft]]]');
  const cls = values.as;
  const base = values.base ?? defaultBase(REPO_ROOT, values.remote);
  const branch = values.branch ?? `auto/${cls}`;
  const pub = { repo: REPO_ROOT, base, branch, dryRun: values["dry-run"], push: values.push, pr: values.pr ? { title: "", body: "" } : undefined, remote: values.remote, gh: process.env.SIM_GH };
  try {
    preflight(pub);
  } catch (e) {
    die(`export: ${(e as Error).message}`);
  }

  const db = new ResultsDb(DB_PATH);
  try {
    // 1. held-out promotion check
    const held = await heldOutCheck(db, positionals[0]!, values);
    const { v, b, vb, bb, check, o } = held;
    if (!check.pass) die(`\n${v.name} does not beat ${b.name} on the held-out set: not exported`, 2);

    // 2. faithful-camera validation
    let validation: string | undefined;
    if (usesCamera(v.source) && !values["no-validate"]) {
      const trainSet = loadScenarioSet(values.train);
      const ov = runOptions({ ...values, n: values["validate-n"] }, trainSet);
      ov.quiet = false;
      const val = await faithfulValidation(db, v, ov, trainSet);
      validation = `${val.pass ? "PASS" : "FAIL"} on ${val.rows.length} ${trainSet.spec.name} scenarios: fast ${f1(val.fastS.mean)}, faithful ${f1(val.faithS.mean)} points (same in ${val.rows.filter((r) => r.fast === r.faithful).length} of ${val.rows.length}); frames with tags ${val.cf.withTags} vs ${val.cv.withTags}${val.pass ? "" : `; ${val.reasons.join("; ")}`}`;
      console.log(`faithful camera: ${validation}`);
      if (!val.pass) die(`\n${v.name} does not hold up with rendered frames: not exported`, 2);
    } else if (usesCamera(v.source)) {
      validation = "skipped (--no-validate)";
    }

    // 3 + 4 happen in the new branch's worktree
    const pkg = v.fqn.split(".").slice(0, -1);
    const opRel = join("TeamCode/src/main/java", ...pkg, `${cls}.java`);
    const reportRel = join("doc/simulation/reports", `${cls}.md`);
    const trainSet = loadScenarioSet(values.train);
    const vt = db.latestBatch(v.name, trainSet.spec.name, { setSha: trainSet.sha, sourceSha: v.sourceSha });
    const bt = db.latestBatch(b.name, trainSet.spec.name, { setSha: trainSet.sha, sourceSha: b.sourceSha });
    const displayName = values.name ?? `Sim: ${cls}`;
    const report = promotionReport({ v, b, className: cls, relPath: opRel, validation, held: { v: vb, b: bb }, train: vt && bt ? { v: vt, b: bt } : null, check, db });
    let reproduced = "";
    const result = await publish({
      ...pub,
      message: `Add ${cls}: simulator-optimized autonomous\n\nFrom sim variant ${v.name} (base ${b.fqn}). Held-out: ${f1(vb.summary!.mean)} vs ${f1(bb.summary!.mean)} points per match (${vb.n} scenarios).\nReport: ${reportRel}. Test it on the robot before using it in a match.\n`,
      log: (l) => console.log(l),
      prepare: async (root) => {
        const teamcode = join(root, "TeamCode/src/main/java");
        writeToTeamCode(v, cls, displayName, teamcode);
        // 3. translates against the base branch's TeamCode
        const op = await compileOpMode([...pkg, cls].join("."), [teamcode]);
        if (op.meta.kind !== "autonomous") throw new Error(`${cls} is not an @Autonomous OpMode after export`);
        // 4. reproduces the variant's run on the first held-out scenario
        const ref: RunRow = db.runs(vb.id)[0]!;
        const run = await runMatch(op, o.robot, ref.scenario, { record: false });
        const same = run.result.autoPoints === ref.result.autoPoints && JSON.stringify(run.result.final) === JSON.stringify(ref.result.final);
        if (!same)
          throw new Error(`the exported file does not reproduce ${v.name} on ${ref.scenarioId}: ${run.result.autoPoints} points at ${JSON.stringify(run.result.final)} vs ${ref.result.autoPoints} at ${JSON.stringify(ref.result.final)}`);
        reproduced = `${ref.scenarioId}: ${ref.result.autoPoints} points, same final pose`;
        console.log(`exported file translates and reproduces ${reproduced}`);
        writeUnder(root, reportRel, report);
        return [opRel, reportRel];
      },
      pr: values.pr
        ? {
            title: `${cls}: simulator-optimized autonomous (${f1(vb.summary!.mean)} vs ${f1(bb.summary!.mean)} held-out points)`,
            body: () => prBody({ cls, displayName, variant: v.name, baseFqn: b.fqn, baseName: b.name, start: v.defaultStart, held: vb.summary!, baseHeld: bb.summary!, diff: check.diff, validation, reproduced, opRel, reportRel }),
            draft: values.draft,
          }
        : undefined,
    });
    if (values["dry-run"]) {
      console.log("\nDry run: nothing committed. Without --dry-run the files above are committed on the new branch.");
      return;
    }
    console.log(`\n${cls} is on branch ${result.branch}${result.pushed ? ` (pushed to ${values.remote})` : " (local; --push to publish it)"}.`);
    if (result.prUrl) console.log(`Pull request: ${result.prUrl}`);
    console.log("Next: build it in Android Studio, run it on the robot from each start it uses, fill in the checklist, then merge.");
  } catch (e) {
    die(`export: ${(e as Error).message}`);
  } finally {
    db.close();
  }
}

function prBody(x: {
  cls: string;
  displayName: string;
  variant: string;
  baseFqn: string;
  baseName: string;
  start: string;
  held: Summary;
  baseHeld: Summary;
  diff: { mean: number; se: number; n: number; wins: number; losses: number };
  validation?: string;
  reproduced: string;
  opRel: string;
  reportRel: string;
}): string {
  const row = (n: string, s: Summary) => `| ${n} | ${f1(s.mean)} ± ${f1(s.se)} | ${f1(s.worst10)} | ${pct(s.tipRate)} | ${pct(s.parkRate)} | ${pct(s.leaveRate)} | ${pct(s.crashRate)} | ${pct(s.violationRate)} |`;
  return `Adds \`${x.opRel}\` ("${x.displayName}"), the simulator's best autonomous so far: sim variant \`${x.variant}\`, derived from \`${x.baseFqn}\`. Full report, with the code diff against the base: \`${x.reportRel}\`.

### Simulator results (held-out scenarios, never used while optimizing)

| OpMode | points ± se | worst 10 % | TIP | PARK | LEAVE | crash | violations |
|---|---|---|---|---|---|---|---|
${row(x.cls, x.held)}
${row(x.baseName, x.baseHeld)}

Paired: ${x.diff.mean >= 0 ? "+" : ""}${f1(x.diff.mean)} ± ${f1(x.diff.se)} points per match over ${x.diff.n} scenarios (better in ${x.diff.wins}, worse in ${x.diff.losses}).
${x.validation ? `Faithful camera: ${x.validation}.\n` : ""}Checked before committing: the file translates against this branch's TeamCode, and re-running it reproduces the variant (${x.reproduced}).

### Before merging (on the real robot)

- [ ] Code reviewed (the diff against \`${x.baseName}\` is in the report)
- [ ] Builds in Android Studio and installs on the Control Hub
- [ ] Start pose: the drive team places the robot as in \`simulation/configs/starts.yaml\` (\`${x.start}\`)
- [ ] Ran at least 5 times from each start it uses; points and anything odd noted below
- [ ] No rule problems seen (starting position, crossing the centre line, controlling more than 4 elements)

| run | start | points | notes |
|---|---|---|---|
| 1 | | | |

Generated by \`bun sim export\`. The simulator's robot model is only as good as its calibration (doc/simulation/CALIBRATION.md).
`;
}
