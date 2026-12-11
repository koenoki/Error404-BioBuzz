/** Finding OpModes: TeamCode classes annotated @Autonomous/@TeleOp, and OpMode specs on the command line. */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join, relative, resolve } from "node:path";
import { TEAMCODE_ROOT } from "./run.ts";

export interface OpModeInfo {
  fqn: string;
  path: string;
  kind: "autonomous" | "teleop" | "none";
  name: string;
  disabled: boolean;
}

/** Scans Java roots for classes annotated @Autonomous/@TeleOp. */
export function listOpModes(roots = [TEAMCODE_ROOT]): OpModeInfo[] {
  const out: OpModeInfo[] = [];
  for (const root of roots) {
    const walk = (d: string) => {
      for (const f of readdirSync(d).sort()) {
        const p = join(d, f);
        if (statSync(p).isDirectory()) walk(p);
        else if (f.endsWith(".java")) {
          const src = readFileSync(p, "utf8");
          const m = /@(Autonomous|TeleOp)\s*(?:\(([^)]*)\))?/.exec(src);
          if (!m) continue;
          const name = /name\s*=\s*"([^"]*)"/.exec(m[2] ?? "")?.[1] ?? /^\s*"([^"]*)"/.exec(m[2] ?? "")?.[1] ?? basename(f, ".java");
          const disabled = /^\s*@Disabled/m.test(src);
          out.push({ fqn: relative(root, p).replace(/\.java$/, "").split("/").join("."), path: p, kind: m[1] === "Autonomous" ? "autonomous" : "teleop", name, disabled });
        }
      }
    };
    if (existsSync(root)) walk(root);
  }
  return out;
}

/** Resolves a class name, FQN or .java path to { fqn, roots }. */
export function resolveOpModeSpec(spec: string): { fqn: string; roots: string[] } {
  if (spec.endsWith(".java")) {
    const p = resolve(spec);
    if (!existsSync(p)) throw new Error(`no such file: ${spec}`);
    const pkg = /^\s*package\s+([\w.]+)\s*;/m.exec(readFileSync(p, "utf8"))?.[1] ?? "";
    const fqn = (pkg ? pkg + "." : "") + basename(p, ".java");
    // source root = the file's directory minus the package path
    const root = resolve(p, "..", ...pkg.split(".").filter(Boolean).map(() => ".."));
    const roots = root === TEAMCODE_ROOT ? [TEAMCODE_ROOT] : [root, TEAMCODE_ROOT];
    return { fqn, roots };
  }
  // a class name, a name as `bun sim list` prints it (camera.AprilTagWebcamExample), or a full name
  const matches = listOpModes().filter((o) => o.fqn.endsWith("." + spec) || o.fqn === spec);
  if (matches.length === 0 && spec.includes(".")) return { fqn: spec, roots: [TEAMCODE_ROOT] };
  if (matches.length === 0) throw new Error(`no OpMode named ${spec} in TeamCode (see: bun sim list)`);
  if (matches.length > 1) throw new Error(`${spec} is ambiguous: ${matches.map((m) => m.fqn).join(", ")}`);
  return { fqn: matches[0]!.fqn, roots: [TEAMCODE_ROOT] };
}
