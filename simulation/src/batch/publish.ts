/**
 * Publishing an exported autonomous (PLAN phase 6): a branch with the new files, committed in a
 * separate git worktree so the current checkout is never touched; optionally pushed, and a pull
 * request opened with the GitHub CLI.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

export interface PublishOptions {
  repo: string;
  /** Branch or commit the new branch starts from (and the pull request's base). */
  base: string;
  branch: string;
  message: string;
  /**
   * Writes the files into the worktree (its root is the argument) and checks them; throws to
   * abort. Returns the paths written, relative to the root.
   */
  prepare: (root: string) => Promise<string[]> | string[];
  /** Check everything and show what would be committed, but create no branch. */
  dryRun?: boolean;
  push?: boolean;
  remote?: string;
  /** body: text, or a function called after the commit (so it can report what prepare found). */
  pr?: { title: string; body: string | (() => string); draft?: boolean };
  /** GitHub CLI executable (tests use a stand-in). */
  gh?: string;
  log?: (line: string) => void;
}

export interface PublishResult {
  branch: string | null;
  commit: string | null;
  files: string[];
  pushed: boolean;
  prUrl: string | null;
}

function run(cmd: string[], cwd: string): string {
  const p = Bun.spawnSync(cmd, { cwd, stdout: "pipe", stderr: "pipe", env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } });
  if (p.exitCode !== 0) throw new Error(`${cmd.slice(0, 3).join(" ")}... failed: ${p.stderr.toString().trim() || p.stdout.toString().trim()}`);
  return p.stdout.toString().trim();
}

const git = (repo: string, ...args: string[]) => run(["git", "-C", repo, ...args], repo);

function exists(repo: string, ref: string): boolean {
  return Bun.spawnSync(["git", "-C", repo, "rev-parse", "--verify", "--quiet", `${ref}^{commit}`], { stdout: "ignore", stderr: "ignore" }).exitCode === 0;
}

/** The remote's default branch (origin/HEAD), else master or main, whichever exists. */
export function defaultBase(repo: string, remote = "origin"): string {
  const p = Bun.spawnSync(["git", "-C", repo, "symbolic-ref", "--short", `refs/remotes/${remote}/HEAD`], { stdout: "pipe", stderr: "ignore" });
  const head = p.exitCode === 0 ? p.stdout.toString().trim().replace(`${remote}/`, "") : "";
  if (head) return head;
  return exists(repo, "master") ? "master" : "main";
}

/** Fails early (before any expensive work) when the branch cannot be published as asked. */
export function preflight(o: Pick<PublishOptions, "repo" | "base" | "branch" | "dryRun" | "push" | "pr" | "gh" | "remote">): void {
  if (!exists(o.repo, o.base)) throw new Error(`base ${o.base} does not exist in ${o.repo}`);
  if (!o.dryRun && exists(o.repo, `refs/heads/${o.branch}`)) throw new Error(`branch ${o.branch} already exists (choose another with --branch, or delete it)`);
  if (o.pr && !o.push) throw new Error("a pull request needs the branch pushed: add --push");
  if (o.push) git(o.repo, "remote", "get-url", o.remote ?? "origin");
  if (o.pr) {
    let ok = false;
    try {
      ok = Bun.spawnSync([o.gh ?? "gh", "--version"], { stdout: "ignore", stderr: "ignore" }).exitCode === 0;
    } catch {
      // not installed
    }
    if (!ok) throw new Error("the GitHub CLI (gh) is needed for --pr: https://cli.github.com/");
  }
}

export async function publish(o: PublishOptions): Promise<PublishResult> {
  const log = o.log ?? (() => {});
  preflight(o);
  const wt = mkdtempSync(join(tmpdir(), "sim-export-"));
  rmSync(wt, { recursive: true });
  const result: PublishResult = { branch: null, commit: null, files: [], pushed: false, prUrl: null };
  git(o.repo, "worktree", "add", "--quiet", ...(o.dryRun ? ["--detach"] : ["-b", o.branch]), wt, o.base);
  let created = !o.dryRun;
  try {
    result.files = await o.prepare(wt);
    if (o.dryRun) {
      log(`dry run: would commit on a new branch ${o.branch} from ${o.base}:`);
      for (const l of git(wt, "status", "--short", "--untracked-files=all").split("\n").filter(Boolean)) log(`  ${l}`);
      git(o.repo, "worktree", "remove", "--force", wt);
      return result;
    }
    git(wt, "add", "--", ...result.files);
    git(wt, "commit", "--quiet", "-m", o.message);
    result.branch = o.branch;
    result.commit = git(wt, "rev-parse", "HEAD");
    created = false; // committed: keep the branch whatever happens next
    log(`committed ${result.commit.slice(0, 10)} on ${o.branch} (from ${o.base})`);
  } catch (e) {
    // nothing committed: leave no half-made branch behind
    git(o.repo, "worktree", "remove", "--force", wt);
    if (created) git(o.repo, "branch", "-D", o.branch);
    throw e;
  }
  git(o.repo, "worktree", "remove", "--force", wt);
  if (o.push) {
    git(o.repo, "push", "--quiet", "-u", o.remote ?? "origin", o.branch);
    result.pushed = true;
    log(`pushed ${o.branch} to ${o.remote ?? "origin"}`);
  }
  if (o.pr) {
    const bodyDir = mkdtempSync(join(tmpdir(), "sim-pr-"));
    try {
      const bodyFile = join(bodyDir, "body.md");
      writeFileSync(bodyFile, typeof o.pr.body === "function" ? o.pr.body() : o.pr.body);
      const out = run([o.gh ?? "gh", "pr", "create", "--base", o.base, "--head", o.branch, "--title", o.pr.title, "--body-file", bodyFile, ...(o.pr.draft ? ["--draft"] : [])], o.repo);
      result.prUrl = out.split("\n").filter(Boolean).at(-1) ?? out;
      log(`pull request: ${result.prUrl}`);
    } finally {
      rmSync(bodyDir, { recursive: true, force: true });
    }
  }
  return result;
}

/** Writes a file under a root, creating directories. */
export function writeUnder(root: string, rel: string, text: string): string {
  const p = join(root, rel);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, text);
  return rel;
}
