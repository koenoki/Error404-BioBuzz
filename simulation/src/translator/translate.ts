/**
 * Java -> TypeScript translation entry point.
 *
 *   const r = await translate({ roots: [teamCodeJavaRoot], entry: "org...AutonomousUseThisCode", outDir });
 *
 * Writes one .ts file per Java file into outDir (mirroring packages) plus a `.lines.json`
 * sidecar mapping TS lines back to Java lines, and returns errors (never partial success: if
 * there are errors nothing is meant to be run).
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { UnitEmitter, type EmittedUnit } from "./emit.ts";
import { JavaProject, TranslationError } from "./model.ts";

export interface TranslateOptions {
  /** Java source roots (directories containing package folders), searched in order. */
  roots: string[];
  /** Fully qualified class name of the OpMode to translate. */
  entry: string;
  /** Output directory for generated TypeScript. */
  outDir: string;
  /** Write files (default true). */
  write?: boolean;
}

export interface TranslateResult {
  ok: boolean;
  errors: TranslationError[];
  units: EmittedUnit[];
  /** Absolute path of the entry module. */
  entryModule: string;
  /** TS export name of the entry class. */
  entryExport: string;
}

const SRC = resolve(import.meta.dir, "..");
export const SDK_MODULE = join(SRC, "sdk", "index.ts");
export const RT_MODULE = join(SRC, "translator", "runtime.ts");

export async function translate(opts: TranslateOptions): Promise<TranslateResult> {
  const roots = opts.roots.map((r) => resolve(r));
  const project = new JavaProject(roots);
  const outDir = resolve(opts.outDir);
  const errors: TranslationError[] = [];
  const outPathOf = (javaPath: string) => {
    const root = roots.find((r) => javaPath.startsWith(r + "/"))!;
    return join(outDir, javaPath.slice(root.length + 1).replace(/\.java$/, ".ts"));
  };
  let entryExport = opts.entry.slice(opts.entry.lastIndexOf(".") + 1);
  let entryModule = "";
  const units: EmittedUnit[] = [];
  try {
    const entry = await project.load(opts.entry);
    entryExport = entry.tsName;
    entryModule = outPathOf(entry.unit.path);
    errors.push(...project.errors);
    for (const unit of project.units.values()) {
      const em = new UnitEmitter(project, unit, { outPathOf, sdkModule: SDK_MODULE, rtModule: RT_MODULE });
      const u = em.emit();
      errors.push(...em.errors);
      units.push(u);
    }
  } catch (e) {
    if (e instanceof TranslationError) errors.push(e);
    else throw e;
  }
  errors.sort((a, b) => (a.file === b.file ? a.line - b.line : a.file < b.file ? -1 : 1));
  const ok = errors.length === 0;
  if (opts.write !== false && ok) {
    for (const u of units) {
      mkdirSync(dirname(u.outPath), { recursive: true });
      writeFileSync(u.outPath, u.code);
      writeFileSync(u.outPath.replace(/\.ts$/, ".lines.json"), JSON.stringify({ java: u.javaPath, lines: u.lineMap }));
    }
  }
  return { ok, errors: dedupe(errors), units, entryModule, entryExport };
}

function dedupe(errs: TranslationError[]): TranslationError[] {
  const seen = new Set<string>();
  return errs.filter((e) => {
    const k = e.format();
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

/** Maps a stack trace of generated code back to Java file:line where possible. */
export async function mapStack(stack: string): Promise<string> {
  const re = /(\/[^\s():]+\.ts):(\d+)(?::\d+)?/g;
  const cache = new Map<string, { java: string; lines: number[] } | null>();
  const out: string[] = [];
  for (const line of stack.split("\n")) {
    let mapped = line;
    for (const m of line.matchAll(re)) {
      const file = m[1]!;
      if (!cache.has(file)) {
        try {
          cache.set(file, await Bun.file(file.replace(/\.ts$/, ".lines.json")).json());
        } catch {
          cache.set(file, null);
        }
      }
      const info = cache.get(file);
      const jl = info?.lines[Number(m[2]) - 1];
      if (info && jl) mapped = `${line}   [${info.java}:${jl}]`;
    }
    out.push(mapped);
  }
  return out.join("\n");
}
