/**
 * Variants (R-O5): copies of a base autonomous with a new class name, edited in
 * simulation/variants/<Name>/ (gitignored) and translated with TeamCode for their imports, so the
 * shared mechanisms code stays common and a variant's diff against its base stays small.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { SIM_ROOT, TEAMCODE_ROOT } from "../sim/run.ts";
import { listOpModes, resolveOpModeSpec } from "../sim/opmodes.ts";
import { defaultStartFor } from "../sim/starts.ts";
import { unifiedDiff } from "./diff.ts";

export const VARIANTS_DIR = join(SIM_ROOT, "variants");

export interface Variant {
  /** Java class simple name; the variant's identity in the results database. */
  name: string;
  fqn: string;
  /** Source roots to translate with (the variant's own root first, then TeamCode). */
  roots: string[];
  sourcePath: string;
  source: string;
  sourceSha: string;
  /** FQN of the TeamCode OpMode it derives from (null: it is a TeamCode OpMode). */
  base: string | null;
  baseSourcePath: string | null;
  /** Default start (configs/opmodes.yaml entry of the variant or its base). */
  defaultStart: string;
}

const META = "variant.json";
const sha = (s: string) => createHash("sha256").update(s).digest("hex").slice(0, 12);

function findJava(dir: string): string | null {
  for (const f of readdirSync(dir)) {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) {
      const r = findJava(p);
      if (r) return r;
    } else if (f.endsWith(".java")) return p;
  }
  return null;
}

const NAME_RE = /^[A-Z][A-Za-z0-9_]*$/;

/** A variant in variants/, or a TeamCode OpMode (as its own baseline). */
export function resolveVariant(spec: string): Variant {
  const vdir = join(VARIANTS_DIR, spec);
  if (NAME_RE.test(spec) && existsSync(join(vdir, META))) {
    const meta = JSON.parse(readFileSync(join(vdir, META), "utf8")) as { base: string; fqn: string };
    const sourcePath = join(vdir, ...meta.fqn.split(".")) + ".java";
    if (!existsSync(sourcePath)) throw new Error(`variant ${spec}: ${relative(process.cwd(), sourcePath)} is missing`);
    const source = readFileSync(sourcePath, "utf8");
    const baseInfo = listOpModes().find((o) => o.fqn === meta.base);
    return {
      name: spec,
      fqn: meta.fqn,
      roots: [vdir, TEAMCODE_ROOT],
      sourcePath,
      source,
      sourceSha: sha(source),
      base: meta.base,
      baseSourcePath: baseInfo?.path ?? null,
      defaultStart: defaultStartFor(meta.fqn) ?? defaultStartFor(meta.base) ?? "red-pos1",
    };
  }
  const { fqn, roots } = resolveOpModeSpec(spec);
  const info = listOpModes(roots).find((o) => o.fqn === fqn);
  if (!info) throw new Error(`${spec} is not an OpMode`);
  const source = readFileSync(info.path, "utf8");
  return {
    name: fqn.split(".").pop()!,
    fqn,
    roots,
    sourcePath: info.path,
    source,
    sourceSha: sha(source),
    base: null,
    baseSourcePath: null,
    defaultStart: defaultStartFor(fqn) ?? "red-pos1",
  };
}

/** The variant's changes against its base's current TeamCode source (null for a base). */
export function variantDiff(v: Variant): string | null {
  if (!v.base || !v.baseSourcePath) return null;
  const baseName = v.base.split(".").pop()!;
  // compare with the class renamed back, so the diff shows only the real changes
  const normalized = renameClass(v.source, v.name, baseName);
  return unifiedDiff(readFileSync(v.baseSourcePath, "utf8"), normalized, `TeamCode/${relative(TEAMCODE_ROOT, v.baseSourcePath)}`, `variant ${v.name}`);
}

/** Replaces a class name as a whole word (class declaration, constructors, references), outside string literals. */
export function renameClass(src: string, from: string, to: string): string {
  const word = new RegExp(`\\b${from}\\b`, "g");
  // string literals (and char literals) are matched as units and kept; only code between them is renamed
  return src.replace(/("(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*')|([^"']+|["'])/g, (_m, lit: string | undefined, code: string | undefined) =>
    lit !== undefined ? lit : code!.replace(word, to),
  );
}

/** Sets the OpMode's display name in its @Autonomous/@TeleOp annotation (the other elements stay). */
export function setOpModeName(src: string, name: string): string {
  // the argument list may contain ")" inside strings: match quoted strings as units
  return src.replace(/@(Autonomous|TeleOp)\b(\s*\(((?:"(?:[^"\\]|\\.)*"|[^)"])*)\))?/, (_m, kind: string, _p: string, args: string | undefined) => {
    const rest = (args ?? "")
      .replace(/(^|,)\s*name\s*=\s*"(?:[^"\\]|\\.)*"\s*(?=,|$)/g, "$1")
      .replace(/^\s*"(?:[^"\\]|\\.)*"\s*(?=,|$)/, "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean)
      .join(", ");
    return `@${kind}(name = ${JSON.stringify(name)}${rest ? ", " + rest : ""})`;
  });
}

/**
 * Creates variants/<name>/ from a TeamCode OpMode or another variant: the class is renamed and the
 * OpMode shown as "<name> (sim variant)". Returns the new variant.
 */
export function createVariant(name: string, from: string): Variant {
  if (!NAME_RE.test(name)) throw new Error(`variant name ${name}: use a Java class name (CamelCase, starting with a capital letter)`);
  if (existsSync(join(VARIANTS_DIR, name))) throw new Error(`variant ${name} already exists (${relative(process.cwd(), join(VARIANTS_DIR, name))})`);
  if (listOpModes().some((o) => o.fqn.endsWith("." + name))) throw new Error(`TeamCode already has a class named ${name}`);
  const src = resolveVariant(from);
  const base = src.base ?? src.fqn;
  const pkg = src.fqn.split(".").slice(0, -1);
  const fqn = [...pkg, name].join(".");
  let text = renameClass(src.source, src.name, name);
  text = setOpModeName(text, `${name} (sim variant)`);
  const path = join(VARIANTS_DIR, name, ...pkg, `${name}.java`);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
  writeFileSync(join(VARIANTS_DIR, name, META), JSON.stringify({ base, fqn, from: src.name, created: new Date().toISOString() }, null, 2) + "\n");
  return resolveVariant(name);
}

/** Variants in variants/. */
export function listVariants(): string[] {
  if (!existsSync(VARIANTS_DIR)) return [];
  return readdirSync(VARIANTS_DIR)
    .filter((d) => existsSync(join(VARIANTS_DIR, d, META)))
    .sort();
}

/**
 * The variant as a TeamCode OpMode named `className` (R-O6): same package as its base, display
 * name `displayName`. Returns the path written. Refuses to overwrite.
 */
export function writeToTeamCode(v: Variant, className: string, displayName: string, root = TEAMCODE_ROOT): string {
  if (!NAME_RE.test(className)) throw new Error(`class name ${className}: use a Java class name`);
  const pkg = v.fqn.split(".").slice(0, -1);
  const path = join(root, ...pkg, `${className}.java`);
  if (existsSync(path)) throw new Error(`${relative(process.cwd(), path)} already exists`);
  let text = renameClass(v.source, v.name, className);
  text = setOpModeName(text, displayName);
  writeFileSync(path, text);
  return path;
}

export { findJava };
