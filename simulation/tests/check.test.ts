/** `bun sim check`: every autonomous is translated (nothing written) and its bots reported. */
import { expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkAutos, formatCheck } from "../src/history/check.ts";
import { SIM_ROOT } from "../src/sim/run.ts";

function javaRoot(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "sim-check-"));
  const dir = join(root, "org/firstinspires/ftc/teamcode/autonomous");
  mkdirSync(dir, { recursive: true });
  for (const [name, src] of Object.entries(files)) writeFileSync(join(dir, name), src);
  return root;
}

const GOOD = `package org.firstinspires.ftc.teamcode.autonomous;
import com.qualcomm.robotcore.eventloop.opmode.Autonomous;
import com.qualcomm.robotcore.eventloop.opmode.LinearOpMode;
@Autonomous(name = "Check Good")
public class CheckGood extends LinearOpMode {
  @Override public void runOpMode() { waitForStart(); }
}
`;
const BAD = `package org.firstinspires.ftc.teamcode.autonomous;
import com.qualcomm.robotcore.eventloop.opmode.Autonomous;
import com.qualcomm.robotcore.eventloop.opmode.LinearOpMode;
import com.example.NotAThing;
@Autonomous
public class CheckBad extends LinearOpMode {
  @Override public void runOpMode() { new NotAThing(); }
}
`;
const TELEOP = `package org.firstinspires.ftc.teamcode.autonomous;
import com.qualcomm.robotcore.eventloop.opmode.TeleOp;
import com.qualcomm.robotcore.eventloop.opmode.OpMode;
@TeleOp
public class CheckTeleOp extends OpMode {
  @Override public void init() {}
  @Override public void loop() {}
}
`;

test("check translates each autonomous, reports errors and autos with no bot, and writes nothing", async () => {
  const root = javaRoot({ "CheckGood.java": GOOD, "CheckBad.java": BAD, "CheckTeleOp.java": TELEOP });
  const before = existsSync(join(SIM_ROOT, "generated")) ? readdirSync(join(SIM_ROOT, "generated")).length : 0;
  const checks = await checkAutos([root]);
  expect(checks.map((c) => c.short).sort()).toEqual(["autonomous.CheckBad", "autonomous.CheckGood"]);
  const good = checks.find((c) => c.short === "autonomous.CheckGood")!;
  const bad = checks.find((c) => c.short === "autonomous.CheckBad")!;
  expect(good.ok).toBe(true);
  expect(good.robots).toEqual([]);
  expect(bad.ok).toBe(false);
  expect(bad.errors.length).toBeGreaterThan(0);
  const text = formatCheck(checks);
  expect(text).toContain("CheckBad does not translate");
  expect(text).toContain("org.firstinspires.ftc.teamcode.autonomous.CheckGood: [two-shooter-bot]");
  expect(existsSync(join(SIM_ROOT, "generated", "check"))).toBe(false);
  expect(existsSync(join(SIM_ROOT, "generated")) ? readdirSync(join(SIM_ROOT, "generated")).length : 0).toBe(before);
});

test("every autonomous in TeamCode translates", async () => {
  const checks = await checkAutos();
  expect(checks.length).toBeGreaterThan(0);
  expect(checks.filter((c) => !c.ok).map((c) => c.short)).toEqual([]);
}, 30000);
