/**
 * Java -> TypeScript equivalence suite (R-C6). Each tests/java/equiv/*.java is a LinearOpMode whose
 * System.out output must equal the trailing `/* EXPECT ... *\/` block. Expected outputs are what the
 * Java code prints on a JVM (hand-derived from the Java Language Specification and JDK docs; no
 * JDK is needed to run the suite).
 */
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { translate, mapStack } from "../src/translator/translate.ts";
import { setHost } from "../src/sdk/host.ts";
import { JSystem } from "../src/sdk/util.ts";
import { TestHost } from "./support/test-host.ts";

const ROOT = join(import.meta.dir, "java");
const DIR = join(ROOT, "equiv");
const OUT = join(import.meta.dir, "../generated/test-equiv");

function expected(src: string): string[] {
  const m = /\/\*\s*EXPECT\n([\s\S]*?)\*\/\s*$/.exec(src);
  if (!m) throw new Error("missing EXPECT block");
  return m[1]!.replace(/\n$/, "").split("\n");
}

describe("translator equivalence", () => {
  for (const f of readdirSync(DIR).filter((x) => x.endsWith(".java")).sort()) {
    test(f, async () => {
      const src = readFileSync(join(DIR, f), "utf8");
      const cls = f.replace(/\.java$/, "");
      const res = await translate({ roots: [ROOT], entry: `equiv.${cls}`, outDir: OUT });
      if (!res.ok) throw new Error(res.errors.map((e) => e.format()).join("\n"));
      const mod = await import(res.entryModule);
      const host = new TestHost();
      setHost(host);
      try {
        const op = new mod[res.entryExport]();
        op.$ctor?.();
        op.$attach();
        op.runOpMode();
      } catch (e: any) {
        throw new Error(await mapStack(e?.stack ?? String(e)));
      } finally {
        JSystem.out.flush();
        setHost(null);
      }
      expect(host.out).toEqual(expected(src));
    });
  }
});
