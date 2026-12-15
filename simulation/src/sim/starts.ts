/**
 * Named start poses (configs/starts.yaml), the per-OpMode default starts (configs/opmodes.yaml) and
 * the robots each OpMode is written for (configs/opmode-robots.yaml).
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { StartPose } from "./scenario.ts";

export interface NamedStart extends StartPose {
  description?: string;
}

const CONFIGS = join(import.meta.dir, "../../configs");

export function loadStarts(path = join(CONFIGS, "starts.yaml")): Record<string, NamedStart> {
  return Bun.YAML.parse(readFileSync(path, "utf8")) as Record<string, NamedStart>;
}

export function defaultStartFor(opmodeFqn: string, path = join(CONFIGS, "opmodes.yaml")): string | null {
  if (!existsSync(path)) return null;
  const m = Bun.YAML.parse(readFileSync(path, "utf8")) as Record<string, string> | null;
  return m?.[opmodeFqn] ?? null;
}

/** The robots (configs/robots names) an OpMode is written for, its default first; [] if not listed. */
export function robotsFor(opmodeFqn: string, path = join(CONFIGS, "opmode-robots.yaml")): string[] {
  if (!existsSync(path)) return [];
  const m = Bun.YAML.parse(readFileSync(path, "utf8")) as Record<string, string[] | string> | null;
  const v = m?.[opmodeFqn];
  return v == null ? [] : Array.isArray(v) ? v : [v];
}

/**
 * Resolves a start given as a name from starts.yaml or inline as "alliance,x,y,heading"
 * (x or y may be "wall"; heading may be "aim:red").
 */
export function resolveStart(spec: string, starts = loadStarts()): StartPose {
  const named = starts[spec];
  if (named) {
    const { description: _d, ...pose } = named;
    return pose;
  }
  const parts = spec.split(",").map((s) => s.trim());
  if (parts.length === 4 && (parts[0] === "red" || parts[0] === "blue")) {
    const num = (s: string) => {
      const v = Number(s);
      if (!Number.isFinite(v)) throw new Error(`bad number "${s}" in start "${spec}"`);
      return v;
    };
    return {
      alliance: parts[0],
      xIn: parts[1] === "wall" ? "wall" : num(parts[1]!),
      yIn: parts[2] === "wall" ? "wall" : num(parts[2]!),
      heading: parts[3]!.startsWith("aim:") ? parts[3]! : num(parts[3]!),
    };
  }
  throw new Error(`unknown start "${spec}": use a name from configs/starts.yaml (${Object.keys(starts).join(", ")}) or "alliance,x,y,heading"`);
}
