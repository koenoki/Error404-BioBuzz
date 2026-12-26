/**
 * What the driver sees of the robot (viewer/bot-status.ts, configs/teleop-controls.yaml): the key
 * hints match what the team's TELEOP code does with those buttons, the held count matches the
 * simulated robot in TELEOP and AUTO, and older replays without the channels still count.
 */
import { afterAll, expect, test } from "bun:test";
import { join } from "node:path";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { prepareTeleop, runTeleop } from "../src/cli/teleop.ts";
import { compileOpMode, runMatch } from "../src/sim/run.ts";
import { loadRobotConfig } from "../src/robot/config.ts";
import { defaultScenario } from "../src/sim/scenario.ts";
import { resolveStart, controlsFor, type ControlHint } from "../src/sim/starts.ts";
import { neutralPad, PAD_FIELDS, type InputEvent, type InputSource } from "../src/sim/gamepad-input.ts";
import { heldAt, heldTotal, keyGroup, statusAt } from "../viewer/bot-status.ts";
import type { Replay } from "../src/replay/format.ts";

const CONFIGS = join(import.meta.dir, "../configs");
const tmp = mkdtempSync(join(tmpdir(), "teleop-controls-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

class AtMatchTimes implements InputSource {
  private i = 0;
  constructor(private readonly at: { t: number; e: Omit<InputEvent, "tp" | "t"> }[]) {}
  poll(_tp: number, matchT: number) {
    const out = [];
    while (this.i < this.at.length && this.at[this.i]!.t <= matchT) out.push(this.at[this.i++]!.e);
    return out;
  }
}
const pad = (field?: string) => {
  const s = neutralPad();
  if (field) s[PAD_FIELDS.indexOf(field as (typeof PAD_FIELDS)[number])] = 1;
  return s;
};
const status = (r: Replay, t: number) => statusAt(r, r.scene.objects.find((o) => o.id === "robot"), t)!;
/** Whether an action is in effect at t. */
function active(r: Replay, action: string, t: number): boolean {
  const s = status(r, t);
  if (action === "intakeIn") return s.intake === "in";
  if (action === "intakeOut") return s.intake === "out";
  if (action === "rampDown") return s.ramp === "down";
  if (action === "rampUp") return s.ramp === "up";
  return ["spinning", "ready", "firing"].includes(s.launchers.find((l) => `launch.${l.name}` === action)!.state);
}
/** The older-replay count (from events) of the same replay. */
const withoutHeld = (r: Replay): Replay => ({ ...r, channels: Object.fromEntries(Object.entries(r.channels).filter(([k]) => !k.startsWith("held."))) });

const listed = Object.keys(Bun.YAML.parse(readFileSync(join(CONFIGS, "teleop-controls.yaml"), "utf8")) as object);

for (const fqn of listed)
  test(`key hints match the code: ${fqn.split(".").pop()}`, async () => {
    const controls = controlsFor(fqn)!;
    // each input of each action in turn: down for 1 s, up for 1 s, down and up again
    const steps: { t: number; action: string; c: ControlHint }[] = [];
    const inputs: ConstructorParameters<typeof AtMatchTimes>[0] = [];
    let t = 0.5;
    for (const [action, c] of Object.entries(controls))
      for (const f of c.inputs) {
        expect(PAD_FIELDS as readonly string[]).toContain(f);
        // from the other position, so that the press is seen to move it
        const opposite = action === "rampUp" ? "rampDown" : action === "rampDown" ? "rampUp" : null;
        if (opposite) {
          inputs.push({ t, e: { pad: 1, s: pad(controls[opposite]!.inputs[0]) } }, { t: t + 0.2, e: { pad: 1, s: pad() } });
          t += 1;
        }
        steps.push({ t, action, c });
        for (const [dt, on] of [[0, true], [1, false], [2, true], [2.2, false]] as const) inputs.push({ t: t + dt, e: { pad: 1, s: pad(on ? f : undefined) } });
        t += 3.5;
      }
    // then a volley: long enough to spin up and fire
    inputs.push({ t, e: { pad: 1, s: pad(controls["launch.pollen"]!.inputs[0]) } });
    t += 5;
    inputs.push({ t, e: { action: "end" } });
    const p = await prepareTeleop({ opmode: fqn, mode: "practice", seed: 1 });
    const { replay: r, result } = await runTeleop(p, new AtMatchTimes(inputs), { out: join(tmp, `${fqn}.replay.json.gz`) });
    expect(result.crashed).toBeFalsy();
    for (const { t: t0, action, c } of steps) {
      const seen = [t0 - 0.05, t0 + 0.9, t0 + 1.9, t0 + 3.2].map((x) => active(r, action, x));
      const want = { hold: [false, true, false, false], toggle: [false, true, true, false], press: [false, true, true, true] }[c.how];
      expect([action, ...seen]).toEqual([action, ...want]);
    }
    // the preload was fired or dropped on the way: the count follows, both ways of counting
    expect(heldTotal(heldAt(r, 0)!)).toBe(4);
    expect(heldTotal(heldAt(r, t)!)).toBeLessThan(4);
    // (events are timed to the physics step, channels to the replay sample: compare away from events)
    for (let x = 0; x < t; x += 0.25) if (!r.events.some((e) => Math.abs(e.t - x - 0.013) < 0.05)) expect(heldAt(withoutHeld(r), x + 0.013)).toEqual(heldAt(r, x + 0.013));
  }, 180_000);

test("the key table groups the keys into driving, intake and shooting", () => {
  const groups = (fqn: string) => {
    const out: Record<string, string[]> = { driving: [], intake: [], shooting: [], other: [] };
    const c = controlsFor(fqn) ?? {};
    for (const p of PAD_FIELDS.map((f) => ({ f, ...keyGroup(f, c) })).sort((a, b) => a.order - b.order)) out[p.group]!.push(p.f);
    return out;
  };
  const g = groups("org.firstinspires.ftc.teamcode.teleop.TeleOpPosition1HiveUp");
  expect(g.driving).toEqual(["left_stick_y", "left_stick_x", "right_stick_x"]);
  expect(g.intake).toEqual(["right_bumper", "left_bumper", "b", "dpad_down", "y", "dpad_up"]);
  expect(g.shooting).toEqual(["right_trigger", "left_trigger"]);
  // not listed in teleop-controls.yaml: only the sticks are known
  const u = groups("no.such.TeleOp");
  expect(u.driving).toEqual(g.driving);
  expect([...u.intake!, ...u.shooting!]).toEqual([]);
  expect(u.other).toContain("right_trigger");
});

test("AUTO: the held count follows the preload, the shots and the intake", async () => {
  const op = await compileOpMode("org.firstinspires.ftc.teamcode.autonomous.SimHiveGardenTwoShooterBotAuto");
  const run = await runMatch(op, loadRobotConfig(join(CONFIGS, "robots/two-shooter-bot.yaml")), defaultScenario(resolveStart("red-hive"), 1));
  const r = run.replay!;
  expect(heldAt(r, 0)).toEqual({ pollen: 4, nectarRed: 0, nectarBlue: 0 });
  expect(r.events.some((e) => e.type === "intake")).toBe(true);
  expect(heldTotal(heldAt(r, 30)!)).toBe(run.result.heldAtAutoEnd);
  expect(heldAt(withoutHeld(r), 30)).toEqual(heldAt(r, 30));
}, 120_000);
