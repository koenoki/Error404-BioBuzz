/** Translates a Java LinearOpMode under tests/java and runs it on a TestHost (no physics). */
import { join } from "node:path";
import { translate, mapStack } from "../../src/translator/translate.ts";
import { setHost } from "../../src/sdk/host.ts";
import { JSystem } from "../../src/sdk/util.ts";
import { TestHost } from "./test-host.ts";

export const JAVA_ROOT = join(import.meta.dir, "../java");

export async function runJava(entry: string, host = new TestHost()): Promise<TestHost> {
  const res = await translate({ roots: [JAVA_ROOT], entry, outDir: join(import.meta.dir, "../../generated/test-java") });
  if (!res.ok) throw new Error(res.errors.map((e) => e.format()).join("\n"));
  const mod = await import(res.entryModule);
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
  return host;
}
