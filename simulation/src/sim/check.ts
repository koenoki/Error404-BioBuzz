/**
 * Checks every autonomous OpMode in TeamCode before the viewer opens (`bun sim check`, run by
 * `make view`): does it translate, and is it assigned to a bot in configs/opmode-robots.yaml (the
 * match viewer lists an auto under its bots). TeamCode is only read; nothing is written.
 */
import { translate } from "../translator/translate.ts";
import type { TranslationError } from "../translator/model.ts";
import { libraryRoots, SIM_ROOT, TEAMCODE_ROOT } from "./run.ts";
import { listOpModes } from "./opmodes.ts";
import { robotsFor } from "./starts.ts";
import { join } from "node:path";

export interface AutoCheck {
  fqn: string;
  /** Without the org.firstinspires.ftc.teamcode. prefix. */
  short: string;
  ok: boolean;
  errors: TranslationError[];
  /** Bots from configs/opmode-robots.yaml; [] when the auto is not assigned to one. */
  robots: string[];
}

const TEAMCODE_PREFIX = "org.firstinspires.ftc.teamcode.";

export async function checkAutos(roots = [TEAMCODE_ROOT]): Promise<AutoCheck[]> {
  const libs = await libraryRoots();
  const out: AutoCheck[] = [];
  for (const o of listOpModes(roots).filter((o) => o.kind === "autonomous")) {
    // write: false, so nothing is written; outDir only names where the files would go
    const r = await translate({ roots: [...roots, ...libs], entry: o.fqn, outDir: join(SIM_ROOT, "generated", "check"), write: false });
    out.push({ fqn: o.fqn, short: o.fqn.replace(TEAMCODE_PREFIX, ""), ok: r.ok, errors: r.errors, robots: robotsFor(o.fqn) });
  }
  return out;
}

/** The report `bun sim check` prints: one line per auto, then what to fix. */
export function formatCheck(checks: AutoCheck[], maxErrors = 5): string {
  const lines: string[] = [];
  const w = Math.max(0, ...checks.map((c) => c.short.length));
  for (const c of checks) {
    const status = !c.ok ? "DOES NOT TRANSLATE" : c.robots.length ? `ok   bots: ${c.robots.join(", ")}` : "ok   bot not set";
    lines.push(`  ${c.short.padEnd(w)}  ${status}`);
  }
  const bad = checks.filter((c) => !c.ok);
  for (const c of bad) {
    lines.push("", `${c.short} does not translate (${c.errors.length} error(s)):`);
    for (const e of c.errors.slice(0, maxErrors)) lines.push(`  ${e.format()}`);
    if (c.errors.length > maxErrors) lines.push(`  ... ${c.errors.length - maxErrors} more: bun sim translate ${c.short}`);
  }
  const unset = checks.filter((c) => c.ok && !c.robots.length);
  if (unset.length) {
    lines.push("", "Not assigned to a bot (the match viewer lists them as \"bot not set\" under every bot).");
    lines.push("To assign one, add a line to simulation/configs/opmode-robots.yaml:");
    for (const c of unset) lines.push(`  ${c.fqn}: [two-shooter-bot]`);
  }
  return lines.join("\n");
}
