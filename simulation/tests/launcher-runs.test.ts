/**
 * Launcher run history (src/batch/launcher-runs.ts): runs saved with their options and versions,
 * reused while the design and the simulator are unchanged, marked out of date after.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadDesign } from "../src/launcher/design.ts";
import { designVersion, findReusable, launcherRuns, launcherSimVersion, listLaunchers, reportKey, saveLauncherRun, statusOf, sweepKey } from "../src/batch/launcher-runs.ts";
import type { SweepResult } from "../src/launcher/sweep.ts";

const dir = mkdtempSync(join(tmpdir(), "launcher-runs-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const loaded = loadDesign("example-underhand");
const speed = (tps: number, hits: number) => ({ tps, hits, n: 10, rate: hits / 10, ci: [0, 1], outcomes: {}, examples: [] });
const sweep = (best: number): SweepResult =>
  ({
    design: loaded.design.name,
    element: "pollen",
    placement: { start: "red-hive" },
    n: 10,
    seed: 1,
    burst: 1,
    firing: "steady",
    speeds: [speed(1200, 5), speed(1300, 8)],
    best: { tps: best, rate: 0.8, band: [1300, 1300] },
    profile: null,
    elapsedS: 1.5,
    warnings: [],
  }) as unknown as SweepResult;
const opts = { element: "pollen", placement: { start: "red-hive" }, speeds: [1200, 1300], n: 10, seed: 1 };

describe("launcher run history", () => {
  test("options keys do not depend on the order options are given in", () => {
    expect(sweepKey(opts)).toBe(sweepKey({ seed: 1, n: 10, speeds: [1200, 1300], placement: { start: "red-hive" }, element: "pollen" }));
    expect(sweepKey(opts)).not.toBe(sweepKey({ ...opts, n: 11 }));
    // defaults filled in: all the design's elements, seed 1, not quick
    expect(reportKey(loaded, { placement: { start: "red-hive" } })).toBe(reportKey(loaded, { elements: [...loaded.design.elements], placement: { start: "red-hive" }, seed: 1, quick: false }));
  });

  test("versions are stable", () => {
    expect(designVersion(loaded)).toBe(designVersion(loadDesign("example-underhand")));
    expect(designVersion(loaded)).not.toBe(designVersion(loadDesign("example-hood")));
    expect(launcherSimVersion()).toMatch(/^[0-9a-f]{12}$/);
  });

  test("a saved run is listed, current, and reused for the same options only", () => {
    const file = saveLauncherRun(dir, loaded, sweep(1300), sweepKey(opts));
    const runs = launcherRuns(dir, { design: loaded.design.name });
    expect(runs).toHaveLength(1);
    expect(runs[0]!.status).toBe("current");
    expect(runs[0]!.summary).toMatchObject({ best: { tps: 1300, rate: 0.8 }, speeds: 2, n: 10 });
    expect(file.endsWith(runs[0]!.file)).toBe(true);
    expect(findReusable(dir, loaded.design.name, "sweep", sweepKey(opts))?.file).toBe(runs[0]!.file);
    expect(findReusable(dir, loaded.design.name, "sweep", sweepKey({ ...opts, seed: 2 }))).toBeNull();
    expect(findReusable(dir, loaded.design.name, "report", sweepKey(opts))).toBeNull();
    const entry = listLaunchers(dir).find((l) => l.name === loaded.design.name)!;
    expect(entry.runs).toBe(1);
    expect(entry.report).toBeNull(); // a sweep is not a report
  });

  test("a changed design or simulator makes a run out of date", () => {
    const row = { designVersion: "aaaaaaaaaaaa", simSha: "bbbbbbbbbbbb" };
    expect(statusOf(row, "aaaaaaaaaaaa", "bbbbbbbbbbbb")).toBe("current");
    expect(statusOf(row, "cccccccccccc", "bbbbbbbbbbbb")).toBe("design changed");
    expect(statusOf(row, "aaaaaaaaaaaa", "cccccccccccc")).toBe("simulator changed");
    expect(statusOf({ designVersion: null, simSha: null }, "aaaaaaaaaaaa", "bbbbbbbbbbbb")).toBe("version unknown");
  });

  test("files added by hand are picked up, deleted ones forgotten", () => {
    // saved before versions were recorded: no optionsKey, no versions
    const legacy = join(dir, "launcher", `${loaded.design.name}-pollen-legacy.json`);
    writeFileSync(legacy, JSON.stringify({ ...sweep(1200), createdAt: "2026-01-01T00:00:00.000Z" }));
    let runs = launcherRuns(dir, { design: loaded.design.name });
    expect(runs).toHaveLength(2);
    const old = runs.find((r) => r.file.endsWith("legacy.json"))!;
    expect(old.optionsKey).toBe(sweepKey(opts));
    unlinkSync(legacy);
    runs = launcherRuns(dir, { design: loaded.design.name });
    expect(runs).toHaveLength(1);
  });
});
