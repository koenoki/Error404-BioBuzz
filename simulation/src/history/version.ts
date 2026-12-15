/**
 * Versions of what a run depends on, so every run can say which code produced it:
 *
 * - the code version: a hash of the Java files the OpMode actually uses (the OpMode and every
 *   TeamCode or variant class it reaches; library sources such as Pedro are pinned by their own
 *   version and left out), plus the git commit and whether those files had uncommitted changes;
 * - the simulator version: a hash of the simulator's own code (src/, outside the CLI, batch and
 *   history tooling), since the same code can score differently on a changed simulator;
 * - the bot config's hash.
 *
 * A copy of each code version's Java is kept once in runs/sources/<id>/ (gitignored), so the code
 * behind any run can be read, diffed and run again after TeamCode has moved on. TeamCode is only
 * read.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import type { RobotConfig } from "../robot/config.ts";

const SIM_ROOT = resolve(import.meta.dir, "../..");
const REPO_ROOT = resolve(SIM_ROOT, "..");
export const SOURCES_DIR = join(SIM_ROOT, "runs", "sources");

export interface CodeFile {
  /** Path under its source root, e.g. org/firstinspires/ftc/teamcode/autonomous/MyAuto.java. */
  path: string;
  /** Where it was read from, relative to the repository (absolute when outside it). */
  from: string;
  sha: string;
}

export interface CodeVersion {
  /** 12 hex digits; the same Java (paths and contents) always gives the same id. */
  id: string;
  /** HEAD when the run was made (null outside a git checkout). */
  commit: string | null;
  /** True when any of the files differs from HEAD or is not in git (e.g. a variant). */
  dirty: boolean;
  files: CodeFile[];
}

const sha = (s: string | Buffer, n = 12) => createHash("sha256").update(s).digest("hex").slice(0, n);

/** The version of these Java files (absolute paths), each under one of the code roots. */
export function codeVersion(javaPaths: string[], codeRoots: string[]): CodeVersion {
  const roots = codeRoots.map((r) => resolve(r));
  const files: CodeFile[] = [];
  const h = createHash("sha256");
  for (const p of [...new Set(javaPaths.map((x) => resolve(x)))].sort()) {
    const root = roots.find((r) => p.startsWith(r + sep));
    if (!root) continue; // a library source: pinned by the library's version
    const text = readFileSync(p);
    const path = relative(root, p).split(sep).join("/");
    const fromRepo = relative(REPO_ROOT, p);
    files.push({ path, from: fromRepo.startsWith("..") ? p : fromRepo.split(sep).join("/"), sha: sha(text) });
  }
  files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  for (const f of files) h.update(f.path).update("\0").update(f.sha).update("\n");
  const { commit, dirty } = gitState(files.map((f) => f.from));
  return { id: h.digest("hex").slice(0, 12), commit, dirty, files };
}

/** HEAD, and whether any of these repository paths differs from it or is not tracked. */
function gitState(paths: string[]): { commit: string | null; dirty: boolean } {
  const git = (args: string[]) => {
    const r = Bun.spawnSync(["git", "-C", REPO_ROOT, ...args], { stdout: "pipe", stderr: "pipe" });
    return r.exitCode === 0 ? r.stdout.toString() : null;
  };
  const head = git(["rev-parse", "HEAD"])?.trim() || null;
  if (!head) return { commit: null, dirty: true };
  const inRepo = paths.filter((p) => !p.startsWith("/"));
  if (inRepo.length < paths.length) return { commit: head, dirty: true };
  if (!inRepo.length) return { commit: head, dirty: false };
  // --ignored: a gitignored file (a variant) is not committed either
  const status = git(["status", "--porcelain", "--ignored", "--", ...inRepo]);
  return { commit: head, dirty: status === null || status.trim().length > 0 };
}

/** Keeps a copy of the version's Java in runs/sources/<id>/ (once); returns that directory. */
export function storeSource(v: CodeVersion, dir = SOURCES_DIR): string {
  const out = join(dir, v.id);
  if (existsSync(join(out, "version.json"))) return out;
  for (const f of v.files) {
    const src = f.from.startsWith("/") ? f.from : join(REPO_ROOT, f.from);
    const dest = join(out, "java", f.path);
    mkdirSync(dirname(dest), { recursive: true });
    writeFileSync(dest, readFileSync(src));
  }
  // written last: its presence means the copy is complete
  writeFileSync(join(out, "version.json"), JSON.stringify({ ...v, stored: new Date().toISOString() }, null, 2));
  return out;
}

/** A stored version: its record and the source root to translate it from (null if not stored). */
export function storedSource(id: string, dir = SOURCES_DIR): { version: CodeVersion & { stored: string }; root: string } | null {
  if (!/^[0-9a-f]{6,64}$/.test(id)) return null;
  const p = join(dir, id, "version.json");
  if (!existsSync(p)) return null;
  return { version: JSON.parse(readFileSync(p, "utf8")), root: join(dir, id, "java") };
}

/** The stored Java of a version, path -> text. */
export function storedFiles(id: string, dir = SOURCES_DIR): Record<string, string> {
  const s = storedSource(id, dir);
  if (!s) return {};
  const out: Record<string, string> = {};
  for (const f of s.version.files) out[f.path] = readFileSync(join(s.root, f.path), "utf8");
  return out;
}

let simMemo: string | null = null;
/** Hash of the simulator's own code: results are comparable only under the same simulator. */
export function simVersion(): string {
  if (simMemo) return simMemo;
  const h = createHash("sha256");
  const walk = (d: string) => {
    for (const f of readdirSync(d).sort()) {
      const p = join(d, f);
      if (statSync(p).isDirectory()) {
        // tooling, not the simulation: editing it does not change how a match plays
        if (f !== "batch" && f !== "cli" && f !== "history") walk(p);
      } else if (f.endsWith(".ts")) h.update(readFileSync(p));
    }
  };
  walk(join(SIM_ROOT, "src"));
  return (simMemo = h.digest("hex").slice(0, 12));
}

/** Hash of a bot config (as loaded, so a fitted config that extends another includes it). */
export function robotConfigHash(robot: RobotConfig): string {
  return sha(JSON.stringify(robot));
}
