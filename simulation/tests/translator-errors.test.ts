/**
 * Code outside the supported subset, or calling SDK features the simulator doesn't implement,
 * must fail translation with a clear message at the right line (R-C4) -- never run differently.
 */
import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { translate } from "../src/translator/translate.ts";

const PRE = `package t;
import com.qualcomm.robotcore.eventloop.opmode.LinearOpMode;
import com.qualcomm.robotcore.hardware.DcMotor;
`;

/** Body goes inside runOpMode(); `members` at class level; `imports` after PRE. The first body line is line 7 of the file. */
function java(body: string, opts: { imports?: string; members?: string } = {}): string {
  return `${PRE}${opts.imports ?? ""}
public class T extends LinearOpMode {
    @Override public void runOpMode() {
${body}
    }
${opts.members ?? ""}
}
`;
}

async function errorsOf(src: string): Promise<string[]> {
  const root = mkdtempSync(join(tmpdir(), "sim-tr-"));
  mkdirSync(join(root, "t"));
  writeFileSync(join(root, "t", "T.java"), src);
  const r = await translate({ roots: [root], entry: "t.T", outDir: join(root, "out"), write: false });
  expect(r.ok).toBe(false);
  return r.errors.map((e) => e.format().replace(/^.*T\.java:/, ""));
}

const cases: [string, string, string | { imports?: string; members?: string }, RegExp][] = [
  ["unsupported SDK method", `DcMotor m = hardwareMap.get(DcMotor.class, "m"); m.getCurrentAlertTotally();`, {}, /getCurrentAlertTotally.*not supported/],
  ["unsupported import", ``, { imports: "import android.util.Log;\n" }, /android\.util\.Log/],
  ["threads", `Thread t = new Thread(() -> {});`, {}, /Thread.*not supported/],
  ["long shift", `long x = 1L << 40;`, {}, /shifts on long are not supported/],
  ["switch expression", `int v = switch (3) { case 3 -> 1; default -> 0; };`, {}, /switch expressions are not supported/],
  ["instanceof pattern", `Object o = "s"; if (o instanceof String s) {}`, {}, /instanceof patterns are not supported/],
  ["class in an anonymous class", `Runnable r = new Runnable() { class X {} public void run() {} };`, {}, /classes declared inside an anonymous class are not supported/],
  ["anonymous class with an interface and arguments", `Runnable r = new Runnable(3) { public void run() {} };`, {}, /cannot take constructor arguments/],
  ["lossy conversion", `int x = 2.5;`, {}, /possible lossy conversion from double to int/],
  ["unknown symbol", `int x = y + 1;`, {}, /cannot find symbol/],
  ["final reassignment", `F = 2;`, { members: "    static final int F = 1;" }, /cannot assign a value to final variable F/],
  ["syntax error", `int x = ;`, {}, /syntax error/i],
];

describe("translator rejects unsupported code", () => {
  for (const [name, body, opts, re] of cases) {
    test(name, async () => {
      const errs = await errorsOf(java(body, typeof opts === "string" ? {} : opts));
      const hit = errs.find((e) => re.test(e));
      if (!hit) throw new Error(`expected an error matching ${re}, got:\n${errs.join("\n")}`);
      // errors carry a line:col position
      expect(hit).toMatch(/^\d+:\d+: error: /);
    });
  }

  test("error points at the offending line", async () => {
    const errs = await errorsOf(java(`        int a = 1;\n        int b = 2.5;`));
    expect(errs[0]).toMatch(/^8:\d+: error: incompatible types/);
  });
});
