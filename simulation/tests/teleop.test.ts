/**
 * TELEOP (bun sim teleop, the /teleop pages): gamepad input reaching the OpMode, recorded inputs
 * playing a match back exactly, TELEOP scoring (FLOWERs, G410, NECTAR entry, PARK), practice mode
 * (alone, no clock), the simulator-driven robots, the live delta stream and the /api/teleop endpoints.
 */
import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { Simulation } from "../src/sim/simulation.ts";
import { loadRobotConfig } from "../src/robot/config.ts";
import { defaultScenario } from "../src/sim/scenario.ts";
import { resolveStart } from "../src/sim/starts.ts";
import { setHost } from "../src/sdk/host.ts";
import { FOULS, POINTS, flowerAxis, flowerWallDir } from "../src/field/spec.ts";
import type { MotorPort, ServoPort } from "../src/sdk/ports.ts";
import { buildOthers, parseLineup } from "../src/sim/bots/index.ts";
import { neutralPad, PAD_FIELDS, TimelineInput, type InputEvent, type InputSource } from "../src/sim/gamepad-input.ts";
import { prepareTeleop, runTeleop } from "../src/cli/teleop.ts";
import { LiveCursor } from "../src/sim/live.ts";
import type { ShotRecord } from "../src/replay/format.ts";

const ROBOTS = join(import.meta.dir, "../configs/robots");
const FIXTURE = join(import.meta.dir, "java/teleop/DriveTeleOp.java");
const tmp = mkdtempSync(join(tmpdir(), "teleop-test-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

let sim: Simulation | null = null;
afterEach(() => {
  setHost(null);
  sim?.free();
  sim = null;
});

const pad = (fields: Record<string, number>) => {
  const s = neutralPad();
  for (const [k, v] of Object.entries(fields)) s[PAD_FIELDS.indexOf(k as (typeof PAD_FIELDS)[number])] = v;
  return s;
};
const hash = (x: unknown) => createHash("sha1").update(JSON.stringify(x)).digest("hex");

/** Inputs at match times: the source turns them into physics times as they are applied. */
class AtMatchTimes implements InputSource {
  private i = 0;
  constructor(private readonly at: { t: number; e: Omit<InputEvent, "tp" | "t"> }[]) {}
  poll(_tp: number, matchT: number) {
    const out = [];
    while (this.i < this.at.length && this.at[this.i]!.t <= matchT) out.push(this.at[this.i++]!.e);
    return out;
  }
}

describe("lineup", () => {
  test("parses roles, levels and robots; rejects bad ones", () => {
    expect(parseLineup("partner:strong,opponent:weak:starter-bot")).toEqual([
      { role: "partner", level: "strong" },
      { role: "opponent", level: "weak", robot: "starter-bot" },
    ]);
    expect(parseLineup("none")).toEqual([]);
    expect(() => parseLineup("partner:godlike")).toThrow(/level/);
    expect(() => parseLineup("referee:weak")).toThrow(/role/);
  });

  test("the other robots get free starts of their alliance, never ours", () => {
    const o = buildOthers({ alliance: "red", startName: "red-hive" }, parseLineup("partner:weak,opponent:medium,opponent:strong"), 1, ROBOTS);
    expect(o.map((x) => [x.role, x.start.alliance, x.label])).toEqual([
      ["partner", "red", "Partner (weak)"],
      ["opponent", "blue", "Opponent 1 (medium)"],
      ["opponent", "blue", "Opponent 2 (strong)"],
    ]);
    expect(() => buildOthers({ alliance: "red" }, parseLineup("partner:weak,partner:weak"), 1, ROBOTS)).toThrow(/one alliance partner/);
  });
});

describe("TELEOP field and scoring", () => {
  async function make(others = "") {
    const robot = loadRobotConfig(join(ROBOTS, "starter-bot.yaml"));
    const start = resolveStart("red-pos1");
    sim = await Simulation.create(robot, defaultScenario(start, 1), { environment: "teleop", record: false, others: buildOthers({ alliance: "red", startName: "red-pos1" }, parseLineup(others), 1, ROBOTS), nectarEntry: "manual" });
    setHost(sim);
    sim.waitForStart();
    return sim;
  }

  test("FLOWER: the top-most NECTAR's alliance owns it, the bottom one gets the bonus; NECTAR before the endgame is G410", async () => {
    const s = await make();
    const before = s.flowerScores()[0]!;
    expect(before.owner).toBeNull(); // 4 POLLEN, no NECTAR
    expect(s.testPutInFlower(0, "nectarBlue", null)).toBe(true);
    expect(s.testPutInFlower(0, "nectarRed", 0)).toBe(true); // ours, at 0 s: not the endgame yet
    expect(s.testG410()).toEqual(["red"]);
    const f = s.flowerScores()[0]!;
    expect(f.owner).toBe("red");
    expect(f.bottom).toBe("blue");
    expect(f.points.red).toBe(f.scoring * POINTS.flowerElement);
    expect(f.points.blue).toBe(POINTS.flowerBottomNectar);
    // a foul's points go to the other alliance, and it is on the penalty list
    expect(s.teleopScore().blue.fouls).toBe(FOULS.major);
    expect(s.teleopScore().red.fouls).toBe(0);
    s.testRunTo(0.5);
    s.codeFinished(null);
    s.finishMatch();
    const pen = s.result().teleop!.penalties;
    expect(pen).toHaveLength(1);
    expect(pen[0]).toMatchObject({ rule: "G410", alliance: "red", robot: "our robot", points: FOULS.major, to: "blue" });
  });

  test("a full FLOWER sends the next element off its top", async () => {
    const s = await make();
    let kept = 0;
    for (let k = 0; k < 8; k++) if (s.testPutInFlower(1, "pollen", null)) kept++;
    expect(kept).toBeGreaterThan(0);
    expect(kept).toBeLessThan(8);
  });

  test("NECTAR unlocks with the endgame and our human player enters it (manual); PARK counts at the end", async () => {
    const s = await make();
    expect(s.nectarInAllianceArea("red")).toBe(5);
    expect(s.enterNectar("red")).toBe(false); // nothing unlocked before a TIP or the endgame
    s.testRunTo(61);
    expect(s.inEndgame()).toBe(true);
    expect(s.enterNectar("red")).toBe(true);
    expect(s.nectarInAllianceArea("red")).toBe(4);
    s.testRunTo(121);
    s.codeFinished(null);
    s.finishMatch();
    const r = s.result();
    expect(r.teleop!.red.park).toBe(0); // red-pos1 is not in the LOADING ZONE
    expect(r.teleop!.blue.total).toBeGreaterThanOrEqual(0);
  }, 60_000); // a whole 2:00 of physics
});

describe("FLOWER pickup", () => {
  /** two-shooter-bot square to FLOWER i, its intake zone over the FLOWER's axis (12.7 in ahead). */
  const flowerStart = (i: number) => {
    const a = flowerAxis(i);
    const w = flowerWallDir(i);
    return { alliance: "red" as const, xIn: a.x - w.x * 12.7, yIn: a.y - w.y * 12.7, heading: (Math.atan2(w.y, w.x) * 180) / Math.PI };
  };
  async function atFlower(i: number, environment: "teleop" | "match" = "teleop") {
    const robot = loadRobotConfig(join(ROBOTS, "two-shooter-bot.yaml"));
    sim = await Simulation.create(robot, defaultScenario(flowerStart(i), 1), { environment, record: false });
    setHost(sim);
    sim.waitForStart();
    for (const m of robot.intake!.motors) (sim.device(m.name) as MotorPort).power = m.inSign;
    return sim;
  }
  const ramp = (s: Simulation, down: boolean) => {
    // as TeleOpPosition1HiveUp: FLOWER_DOWN 0.47 / FLOWER_UP 0, flower1 REVERSED
    for (const [n, rev] of [["flower1", true], ["flower2", false]] as const) {
      const p = s.device(n) as ServoPort;
      p.pwmEnabled = true;
      p.commanded = rev ? 1 - (down ? 0.47 : 0) : down ? 0.47 : 0;
    }
  };
  const flowerIntakes = (s: Simulation) => {
    s.codeFinished(null);
    s.finishMatch();
    return s.result().teleop!.flowerIntakes;
  };

  test("two-shooter-bot takes POLLEN from a FLOWER only with its ramp (flower1/flower2) down", async () => {
    const up = await atFlower(0);
    ramp(up, false);
    up.testRunTo(3);
    expect(up.flowerContents()[0]!.kinds).toHaveLength(4);
    expect(flowerIntakes(up)).toBe(0);
    up.free();
    sim = null;
    setHost(null);
    const down = await atFlower(0);
    ramp(down, true);
    down.testRunTo(3);
    expect(down.flowerContents()[0]!.kinds.length).toBeLessThan(4);
    expect(flowerIntakes(down)).toBeGreaterThan(0);
  }, 60_000);

  test("in AUTO too: the ramp gates FLOWER POLLEN the same way (the team's autos hold it up)", async () => {
    for (const down of [false, true]) {
      const s = await atFlower(1, "match");
      ramp(s, down);
      s.testRunTo(3);
      if (down) expect(s.flowerContents()[1]!.kinds.length).toBeLessThan(4);
      else expect(s.flowerContents()[1]!.kinds).toHaveLength(4);
      s.free();
      sim = null;
      setHost(null);
    }
  }, 60_000);

  test("the team's TeleOpPosition1HiveUp: B brings the ramp down, the intake (right bumper: power -1, in) takes FLOWER POLLEN", async () => {
    const a = flowerStart(2);
    const start = `red,${a.xIn},${a.yIn},${a.heading}`;
    const run = async (buttons: Record<string, number>, tag: string) => {
      const p = await prepareTeleop({ opmode: "TeleOpPosition1HiveUp", start, lineup: "none", seed: 1 });
      expect(p.robotName).toBe("two-shooter-bot"); // the TeleOp's default robot (configs/opmode-robots.yaml)
      const inputs = new AtMatchTimes([
        { t: 0.5, e: { pad: 1, s: pad(buttons) } },
        { t: 0.6, e: { pad: 1, s: pad({}) } },
        { t: 5, e: { action: "end" } },
      ]);
      const r = await runTeleop(p, inputs, { out: join(tmp, `flower-${tag}.replay.json.gz`) });
      expect(r.result.crashed).toBeFalsy();
      return r.result.teleop!.flowerIntakes;
    };
    expect(await run({ right_bumper: 1 }, "up")).toBe(0); // ramp up (FLOWER_UP at init)
    expect(await run({ b: 1, right_bumper: 1 }, "down")).toBeGreaterThan(0);
  }, 120_000);
});

describe("driving", () => {
  test("gamepad1 drives the TELEOP code; recorded inputs play the match back exactly", async () => {
    const p = await prepareTeleop({ opmode: FIXTURE, robot: "starter-bot", start: "red-pos1", lineup: "opponent:weak", seed: 3 });
    const live = new AtMatchTimes([
      { t: 0.5, e: { pad: 1, s: pad({ left_stick_y: -1 }) } },
      { t: 2.0, e: { pad: 1, s: pad({ right_stick_x: 0.6 }) } },
      { t: 2.6, e: { pad: 2, s: pad({ a: 1 }) } },
      { t: 2.7, e: { pad: 2, s: pad({}) } },
      { t: 2.8, e: { pad: 1, s: pad({}) } },
      { t: 3.0, e: { action: "nectar" } },
      { t: 6.0, e: { action: "end" } },
    ]);
    const a = await runTeleop(p, live, { out: join(tmp, "a.replay.json.gz") });
    expect(a.replay.inputs!.length).toBe(7);
    expect(a.result.teleop).toBeDefined();
    expect(a.replay.meta.durationS).toBeCloseTo(9, 1); // ended at 6 s, then 3 s to settle
    // it drove forward (+x from red-pos1 facing the field) and the code saw gamepad2's A
    const tr = a.replay.tracks.robot!;
    const x0 = tr.p[0]! / 1000;
    const x1 = tr.p[(tr.t.length - 1) * 7]! / 1000;
    expect(Math.abs(x1 - x0)).toBeGreaterThan(0.5);
    expect(a.replay.telemetry.at(-1)!.lines.join(" ")).toContain("presses : 1");
    // the scoreboard: every score sample carries the breakdown, adding up to the totals
    expect(a.replay.score.length).toBeGreaterThan(0);
    for (const sc of a.replay.score) {
      for (const al of ["red", "blue"] as const) {
        const d = sc.detail![al];
        expect(d.tips + d.cell + d.flower + d.flowerBottom + d.garden + d.park + d.fouls).toBe(d.total);
        expect(sc[al]).toBe(d.total);
      }
    }
    const p2 = await prepareTeleop({ opmode: FIXTURE, robot: "starter-bot", start: "red-pos1", lineup: "opponent:weak", seed: 3 });
    const b = await runTeleop(p2, new TimelineInput(a.replay.inputs as InputEvent[]), { out: join(tmp, "b.replay.json.gz") });
    expect(hash(b.replay.tracks)).toBe(hash(a.replay.tracks));
    expect(hash(b.replay.shots)).toBe(hash(a.replay.shots));
    expect(b.result.teleop).toEqual(a.result.teleop);
  }, 60_000);

  test("live deltas add up to the replay", async () => {
    const p = await prepareTeleop({ opmode: FIXTURE, robot: "starter-bot", start: "red-pos1", lineup: "partner:medium", seed: 2 });
    let cursor: LiveCursor | null = null;
    const acc = new Map<string, number>();
    let events = 0;
    let n = 0;
    const r = await runTeleop(p, new AtMatchTimes([{ t: 4, e: { action: "end" } }]), {
      out: join(tmp, "c.replay.json.gz"),
      beforeStep: (s) => {
        if (n++ % 50) return;
        cursor ??= new LiveCursor(s);
        const d = cursor.delta();
        for (const [id, tr] of Object.entries(d.tracks)) acc.set(id, (acc.get(id) ?? 0) + tr.t.length);
        events += d.events.length;
      },
    });
    const last = cursor!.delta();
    for (const [id, tr] of Object.entries(last.tracks)) acc.set(id, (acc.get(id) ?? 0) + tr.t.length);
    events += last.events.length;
    for (const [id, tr] of Object.entries(r.replay.tracks)) expect(acc.get(id) ?? 0).toBe(tr.t.length);
    expect(events).toBe(r.replay.events.length);
  }, 60_000);
});

describe("POLLEN from the autos' launch spot (two-shooter-bot, the team's TeleOp)", () => {
  /** Right trigger held from red-hive until the 4 preloaded POLLEN are gone. */
  const volley = async (seed: number, beforeStep?: (s: Simulation) => void) => {
    const p = await prepareTeleop({ opmode: "org.firstinspires.ftc.teamcode.teleop.TeleOpPosition1HiveUp", mode: "practice", start: "red-hive", seed });
    return runTeleop(p, new AtMatchTimes([{ t: 0.3, e: { pad: 1, s: pad({ right_trigger: 1 }) } }, { t: 6, e: { action: "end" } }]), { out: join(tmp, `volley${seed}.replay.json.gz`), beforeStep });
  };

  test("about half go in: the gate waits for 98 % of the flywheel speed before each ball", async () => {
    let fired = 0;
    let inCell = 0;
    for (const seed of [1, 2, 3, 4, 5, 6]) {
      const r = await volley(seed);
      // one at a time, each after the flywheel is back to speed (0.3 s apart with the gate left open)
      const t = r.replay.shots.map((s) => s.t);
      for (let i = 1; i < t.length; i++) expect(t[i]! - t[i - 1]!).toBeGreaterThan(0.4);
      fired += r.result.shotsFired;
      inCell += r.result.shotsInCell;
    }
    expect(fired).toBe(24);
    expect(inCell).toBeGreaterThanOrEqual(8); // 10 of 48 over 12 seeds with the gate opened at 90 % and left open
    expect(inCell).toBeLessThan(20); // many arrive after the HIVE has tipped
  }, 120_000);

  test("live: a launched ball is reported in the air until it lands, with its whole path", async () => {
    let cursor: LiveCursor | null = null;
    const shots: ShotRecord[] = [];
    let n = 0;
    let flew = 0;
    let flewWithResult = 0;
    const take = () => {
      const d = cursor!.delta();
      shots.splice(d.shotsFrom, Infinity, ...structuredClone(d.shots));
      flew += d.flying.length;
      flewWithResult += d.flying.filter((i) => shots[i]!.result !== "flying").length;
      return d;
    };
    // seed 3: a ball bounces off the rim
    const r = await volley(3, (s) => {
      if (n++ % 8) return;
      cursor ??= new LiveCursor(s);
      take();
    });
    expect(take().flying).toEqual([]);
    expect(flew).toBeGreaterThan(20);
    expect(flewWithResult).toBeGreaterThan(0); // off the rim, still flying: its path goes on
    expect(shots).toEqual(r.replay.shots);
  }, 60_000);
});

describe("practice mode", () => {
  test("our robot alone, no match clock or endgame: it runs past 2:00 until the driver ends it", async () => {
    const p = await prepareTeleop({ opmode: FIXTURE, mode: "practice", robot: "starter-bot", start: "red-pos1", lineup: "opponent:strong", seed: 1 });
    expect(p.lineup).toBe("none"); // practice ignores the lineup
    const r = await runTeleop(p, new AtMatchTimes([{ t: 0.5, e: { pad: 1, s: pad({ left_stick_y: -0.5 }) } }, { t: 1, e: { pad: 1, s: neutralPad() } }, { t: 130, e: { action: "end" } }]), { out: join(tmp, "practice.replay.json.gz") });
    expect(r.replay.meta.teleop?.mode).toBe("practice");
    expect(r.replay.scene.objects.filter((o) => o.type === "robot").length).toBe(1);
    const end = r.replay.events.find((e) => e.type === "teleop_end")!;
    expect(end.t).toBeGreaterThan(129);
    expect(end.t).toBeLessThan(131);
    expect(r.replay.events.some((e) => e.type === "endgame")).toBe(false);
    await expect(prepareTeleop({ opmode: FIXTURE, mode: "x" as "match" })).rejects.toThrow("match or practice");
  }, 180_000);
});

describe("simulator-driven robots", () => {
  test("a strong opponent scores in its CELL; a whole match with no driver input runs", async () => {
    const p = await prepareTeleop({ opmode: FIXTURE, robot: "starter-bot", start: "red-pos1", lineup: "opponent:strong", seed: 1 });
    const r = await runTeleop(p, null, { out: join(tmp, "d.replay.json.gz") });
    const opp = r.result.teleop!.robots[0]!;
    expect(opp.label).toBe("Opponent 1 (strong)");
    expect(opp.shots).toBeGreaterThan(3);
    expect(opp.inCell).toBeGreaterThan(0);
    expect(r.result.teleop!.blue.total).toBeGreaterThan(r.result.teleop!.red.total);
    expect(r.replay.scene.objects.filter((o) => o.type === "robot").length).toBe(2);
  }, 120_000);
});

describe("/api/teleop", () => {
  test("options list TELEOP OpModes, bots and levels; a live match over the WebSocket is saved", async () => {
    const { startViewer } = await import("../viewer/server.ts");
    const server = startViewer({ port: 0, hostname: "127.0.0.1", runsDir: tmp });
    try {
      const base = `http://127.0.0.1:${server.port}`;
      const o = await (await fetch(`${base}/api/teleop/options`)).json();
      expect(o.levels.map((l: { name: string }) => l.name)).toEqual(["weak", "medium", "strong"]);
      expect(o.robots.some((r: { name: string }) => r.name === "practice-bot")).toBe(true);
      expect(Array.isArray(o.teleops)).toBe(true);
      const ws = new WebSocket(`ws://127.0.0.1:${server.port}/api/teleop/live`);
      const got: string[] = [];
      const done = new Promise<{ replay: string }>((res, rej) => {
        ws.onmessage = (e) => {
          const m = JSON.parse(String(e.data));
          got.push(m.type);
          if (m.type === "ready") {
            ws.send(JSON.stringify({ type: "pad", pad: 1, s: pad({ left_stick_y: -1 }) }));
            setTimeout(() => ws.send(JSON.stringify({ type: "end" })), 1500);
          }
          if (m.type === "done") res(m);
          if (m.type === "error") rej(new Error(m.message));
        };
      });
      ws.onopen = () => ws.send(JSON.stringify({ type: "start", cfg: { opmode: FIXTURE, robot: "starter-bot", start: "red-pos1", lineup: "none" } }));
      const m = await done;
      ws.close();
      expect(got).toContain("delta");
      const rp = await (await fetch(`${base}/api/replays/${encodeURIComponent(m.replay)}`)).json();
      expect(rp.meta.environment).toBe("teleop");
      expect(rp.inputs.some((i: InputEvent) => i.pad === 1)).toBe(true);
      expect(rp.inputs.at(-1).action).toBe("end");
      expect(rp.meta.teleop.mode).toBe("match");
      // the pages: /teleop lists the TELEOPs, /teleop/field is the field
      for (const path of ["/teleop", "/teleop/field"]) expect((await fetch(`${base}${path}`)).status).toBe(200);
      expect(await (await fetch(`${base}/teleop`)).text()).toContain("teleops");
    } finally {
      server.stop(true);
    }
  }, 90_000);
});
