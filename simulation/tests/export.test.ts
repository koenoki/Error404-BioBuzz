/** Export (PLAN phase 6): publishing a branch from a worktree, pushing it, opening a pull request. */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defaultBase, preflight, publish, writeUnder } from "../src/batch/publish.ts";
import { usesCamera } from "../src/cli/export.ts";

let dir: string;
let repo: string;
let remote: string;
let gh: string;

const sh = (cwd: string, ...cmd: string[]) => {
  const p = Bun.spawnSync(cmd, { cwd, stdout: "pipe", stderr: "pipe" });
  if (p.exitCode !== 0) throw new Error(`${cmd.join(" ")}: ${p.stderr.toString()}`);
  return p.stdout.toString().trim();
};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "export-test-"));
  remote = join(dir, "remote.git");
  repo = join(dir, "repo");
  sh(dir, "git", "init", "--quiet", "--bare", remote);
  sh(dir, "git", "init", "--quiet", "-b", "master", repo);
  sh(repo, "git", "config", "user.name", "Test");
  sh(repo, "git", "config", "user.email", "test@example.invalid");
  writeFileSync(join(repo, "README.md"), "team code\n");
  sh(repo, "git", "add", ".");
  sh(repo, "git", "commit", "--quiet", "-m", "init");
  sh(repo, "git", "remote", "add", "origin", remote);
  sh(repo, "git", "push", "--quiet", "origin", "master");
  // a work branch is checked out, with uncommitted changes the export must not touch
  sh(repo, "git", "checkout", "--quiet", "-b", "work");
  writeFileSync(join(repo, "scratch.txt"), "uncommitted\n");
  // stand-in for the GitHub CLI: records its arguments and the body, prints a URL
  gh = join(dir, "gh");
  writeFileSync(gh, `#!/bin/sh\nif [ "$1" = "--version" ]; then echo "gh fake"; exit 0; fi\necho "$@" > "${dir}/gh-args"\nwhile [ $# -gt 0 ]; do if [ "$1" = "--body-file" ]; then cp "$2" "${dir}/gh-body"; fi; shift; done\necho "https://github.com/example/repo/pull/7"\n`);
  chmodSync(gh, 0o755);
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

const files = (root: string) => [writeUnder(root, "TeamCode/Auto.java", "class Auto {}\n"), writeUnder(root, "doc/reports/Auto.md", "# report\n")];

describe("export: publish", () => {
  test("commits on a new branch from the base in a worktree; the checkout is untouched", async () => {
    let seen = "";
    const r = await publish({ repo, base: "master", branch: "auto/Auto", message: "Add Auto", prepare: (root) => ((seen = root), files(root)) });
    expect(r.branch).toBe("auto/Auto");
    expect(r.pushed).toBe(false);
    expect(sh(repo, "git", "show", "--name-only", "--format=%s", "auto/Auto").split("\n")).toEqual(["Add Auto", "", "TeamCode/Auto.java", "doc/reports/Auto.md"]);
    expect(sh(repo, "git", "rev-parse", "auto/Auto~1")).toBe(sh(repo, "git", "rev-parse", "master"));
    // the user's checkout: same branch, uncommitted file still there, no exported files
    expect(sh(repo, "git", "branch", "--show-current")).toBe("work");
    expect(readFileSync(join(repo, "scratch.txt"), "utf8")).toBe("uncommitted\n");
    expect(existsSync(join(repo, "TeamCode/Auto.java"))).toBe(false);
    // the worktree is gone
    expect(existsSync(seen)).toBe(false);
    expect(sh(repo, "git", "worktree", "list").split("\n").length).toBe(1);
  });

  test("push and pull request", async () => {
    let committed = false;
    const r = await publish({
      repo, base: "master", branch: "auto/Auto", message: "Add Auto", push: true, gh,
      prepare: (root) => files(root),
      pr: { title: "Auto: better", draft: true, body: () => ((committed = existsSync(join(repo, ".git/refs/heads/auto/Auto"))), "results\n- [ ] robot test") },
    });
    expect(r.pushed).toBe(true);
    expect(sh(remote, "git", "rev-parse", "auto/Auto")).toBe(r.commit!);
    expect(r.prUrl).toBe("https://github.com/example/repo/pull/7");
    const args = readFileSync(join(dir, "gh-args"), "utf8");
    expect(args).toContain("pr create --base master --head auto/Auto --title Auto: better");
    expect(args).toContain("--draft");
    expect(readFileSync(join(dir, "gh-body"), "utf8")).toBe("results\n- [ ] robot test");
    expect(committed).toBe(true); // the body is written after the commit
  });

  test("a failing check leaves no branch and no worktree", async () => {
    await expect(publish({ repo, base: "master", branch: "auto/Auto", message: "x", prepare: (root) => { files(root); throw new Error("does not reproduce"); } })).rejects.toThrow("does not reproduce");
    expect(Bun.spawnSync(["git", "-C", repo, "rev-parse", "--verify", "--quiet", "auto/Auto"]).exitCode).not.toBe(0);
    expect(sh(repo, "git", "worktree", "list").split("\n").length).toBe(1);
  });

  test("dry run: checks and lists, creates nothing", async () => {
    const lines: string[] = [];
    const r = await publish({ repo, base: "master", branch: "auto/Auto", message: "x", dryRun: true, log: (l) => lines.push(l), prepare: (root) => files(root) });
    expect(r.branch).toBeNull();
    expect(lines.join("\n")).toContain("?? TeamCode/Auto.java");
    expect(Bun.spawnSync(["git", "-C", repo, "rev-parse", "--verify", "--quiet", "auto/Auto"]).exitCode).not.toBe(0);
    expect(sh(repo, "git", "worktree", "list").split("\n").length).toBe(1);
  });

  test("preflight refuses what cannot work, before any simulation", async () => {
    expect(() => preflight({ repo, base: "nope", branch: "auto/A" })).toThrow(/base nope/);
    sh(repo, "git", "branch", "auto/Taken", "master");
    expect(() => preflight({ repo, base: "master", branch: "auto/Taken" })).toThrow(/already exists/);
    expect(() => preflight({ repo, base: "master", branch: "auto/A", pr: { title: "", body: "" } })).toThrow(/--push/);
    expect(() => preflight({ repo, base: "master", branch: "auto/A", push: true, remote: "nowhere" })).toThrow();
    expect(() => preflight({ repo, base: "master", branch: "auto/A", push: true, pr: { title: "", body: "" }, gh: join(dir, "no-gh") })).toThrow(/GitHub CLI/);
    expect(defaultBase(repo)).toBe("master");
  });

  test("camera use is detected from the source", () => {
    expect(usesCamera("import org.firstinspires.ftc.vision.VisionPortal;")).toBe(true);
    expect(usesCamera("AprilTagProcessor tags = ...")).toBe(true);
    expect(usesCamera("// drives by time\nsleep(500);")).toBe(false);
  });
});
