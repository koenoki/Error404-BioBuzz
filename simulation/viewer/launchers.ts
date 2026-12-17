/**
 * Launchers page (/launcher): every launcher design and how it performs, from its latest saved
 * reliability report (API: viewer/sims/launcher-api.ts, run history: src/batch/launcher-runs.ts).
 * A row opens the launcher's page (/launcher/design?design=<name>). A launcher with no current
 * report can be reported from here; the report is saved and reused until the design or the
 * simulator changes.
 */
import type { LauncherEntry, RunSummary } from "../src/batch/launcher-runs.ts";

interface Job {
  id: string;
  kind: string;
  design: string;
  state: "queued" | "running" | "done" | "error";
  done: number;
  total: number;
  file?: string;
  error?: string;
}

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
const pct = (x: number) => `${Math.round(x * 100)} %`;
const when = (iso: string) => new Date(iso).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
const detail = (name: string, file?: string) => `/launcher/design?design=${encodeURIComponent(name)}${file ? `&run=${encodeURIComponent(file)}` : ""}`;

async function get<T>(url: string): Promise<T> {
  const r = await fetch(url);
  const j = await r.json();
  if (!r.ok) throw new Error(j.error ?? r.statusText);
  return j as T;
}
async function post<T>(url: string, body: unknown): Promise<T> {
  const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const j = await r.json();
  if (!r.ok) throw new Error(j.error ?? r.statusText);
  return j as T;
}

let launchers: LauncherEntry[] = [];
let jobs: Job[] = [];
const status = (t: string) => ($("status").textContent = t);

function placementLabel(p: unknown): string {
  const q = p as { start?: string; distanceIn?: number; alliance?: string; lateralIn?: number };
  if (q?.start) return `from ${q.start}`;
  if (q?.distanceIn !== undefined) return `${q.distanceIn} in from the ${q.alliance ?? "red"} CELL${q.lateralIn ? `, ${q.lateralIn} in aside` : ""}`;
  return "";
}

const STALE: Record<string, string> = {
  "design changed": "The design (its file, CAD or robot config) changed since this report: run it again",
  "simulator changed": "The launcher simulator changed since this report: run it again",
  "version unknown": "Saved before versions were recorded, and the design or simulator changed since: run it again to be sure",
};

function reportCell(l: LauncherEntry, job: Job | undefined): string {
  const r = l.report;
  const run = job && (job.state === "queued" || job.state === "running");
  const progress = run
    ? `<div><progress max="${job!.total}" value="${job!.done}"></progress> <span class="hint">${job!.state === "queued" ? "queued" : `${pct(job!.total ? job!.done / job!.total : 0)}`}</span></div>`
    : job?.state === "error"
      ? `<div class="error">${esc(job.error ?? "failed")}</div>`
      : "";
  if (!r) return `<span class="hint">no report yet</span>${l.runs ? `<div class="hint">${l.runs} other run${l.runs > 1 ? "s" : ""}</div>` : ""}${progress}`;
  const s = r.summary as RunSummary;
  const badge = r.status === "current" ? `<span class="badge current" title="The design and the simulator are unchanged since: no need to run it again">current</span>` : `<span class="badge warn" title="${esc(STALE[r.status] ?? r.status)}">out of date</span>`;
  return `${badge} <span class="hint">${esc(when(r.created))}</span>
    <div class="hint">${esc(placementLabel(r.placement))}${s.firing === "gate" ? `, as the code fires (${s.burst} balls)` : ""}${s.quick ? ", quick" : ""}</div>
    ${l.runs > 1 ? `<div class="hint">${l.runs} saved runs</div>` : ""}${progress}`;
}

function rateCell(rec: { rate: number; ci: [number, number] }): string {
  return `<span class="meter" aria-hidden="true"><b style="left:${rec.ci[0] * 100}%;width:${Math.max(0, rec.ci[1] - rec.ci[0]) * 100}%"></b><i style="width:${rec.rate * 100}%"></i></span><b>${pct(rec.rate)}</b> <span class="hint">${pct(rec.ci[0])}–${pct(rec.ci[1])}</span>`;
}

function rows(l: LauncherEntry): string {
  const job = [...jobs].find((j) => j.design === l.name && j.kind === "report");
  const running = job && (job.state === "queued" || job.state === "running");
  const r = l.report;
  const els = (r?.summary as RunSummary | undefined)?.elements ?? [];
  const lines = els.length ? els : l.elements.map((e) => ({ element: e }) as NonNullable<RunSummary["elements"]>[number]);
  const n = Math.max(1, lines.length);
  const stale = r && r.status !== "current" ? " stale" : "";
  const action = l.error
    ? ""
    : running
      ? `<button type="button" disabled>Running…</button>`
      : `<button type="button" class="run" data-design="${esc(l.name)}" data-force="${r?.status === "current" ? "1" : ""}" title="${r?.status === "current" ? "Run the same report again (the saved one is current: the result would be the same)" : "Run the reliability report (all elements, ~10–40 s each); it is saved"}">${r ? (r.status === "current" ? "Run again" : "Run report") : "Run report"}</button>`;
  const head = `<td class="name l" rowspan="${n}"><a href="${detail(l.name, r?.file)}">${esc(l.name)}</a><div class="desc">${esc(l.description)}</div>${l.error ? `<div class="error">${esc(l.error)}</div>` : ""}</td>`;
  const tail = `<td class="report l" rowspan="${n}">${reportCell(l, job)}</td><td class="actions" rowspan="${n}">${action}</td>`;
  if (!lines.length) return `<tr class="click first${stale}" data-design="${esc(l.name)}">${head}<td class="l" colspan="6"><span class="hint">–</span></td>${tail}</tr>`;
  return lines
    .map((e, i) => {
      const rec = e.recommended;
      const cells = !r
        ? `<td class="l">${esc(e.element)}</td><td colspan="5" class="l"><span class="hint">not reported</span></td>`
        : !rec
          ? `<td class="l">${esc(e.element)}</td><td colspan="4" class="l"><span class="error">no speed scored</span></td><td class="m">${e.squeezeMm != null ? `${e.squeezeMm.toFixed(1)} mm` : "–"}</td>`
          : `<td class="l">${esc(e.element)}</td>
             <td class="rec${stale}">${rec.tps}</td>
             <td class="rate l${stale}">${rateCell(rec)}</td>
             <td class="m">${rec.band[0]}–${rec.band[1]}</td>
             <td class="m">${e.atTarget ? `${pct(e.atTarget.rate)} <span class="hint">at ${e.atTarget.tps}</span>` : "–"}</td>
             <td class="m">${e.squeezeMm != null ? `${e.squeezeMm.toFixed(1)} mm` : "–"}</td>`;
      return `<tr class="click${i === 0 ? " first" : ""}${stale}" data-design="${esc(l.name)}">${i === 0 ? head : ""}${cells}${i === 0 ? tail : ""}</tr>`;
    })
    .join("");
}

function render(): void {
  // reported launchers first (best hit rate first), then the rest by name
  const best = (l: LauncherEntry) => Math.max(-1, ...((l.report?.summary as RunSummary | undefined)?.elements ?? []).map((e) => e.recommended?.rate ?? 0));
  const sorted = [...launchers].sort((a, b) => best(b) - best(a) || a.name.localeCompare(b.name));
  const body = $("launchers").querySelector("tbody")!;
  body.innerHTML = sorted.map(rows).join("");
  body.querySelectorAll<HTMLTableRowElement>("tr.click").forEach((tr) => {
    const d = tr.dataset.design!;
    const group = () => body.querySelectorAll<HTMLTableRowElement>(`tr[data-design="${CSS.escape(d)}"]`);
    tr.addEventListener("mouseenter", () => group().forEach((x) => x.classList.add("group-hover")));
    tr.addEventListener("mouseleave", () => group().forEach((x) => x.classList.remove("group-hover")));
    tr.addEventListener("click", (ev) => {
      if ((ev.target as HTMLElement).closest("button, a, progress")) return;
      const l = launchers.find((x) => x.name === d);
      location.href = detail(d, l?.report?.file);
    });
  });
  body.querySelectorAll<HTMLButtonElement>("button.run").forEach((b) => b.addEventListener("click", () => runReport(b.dataset.design!, !!b.dataset.force)));
  const n = launchers.filter((l) => l.report).length;
  const stale = launchers.filter((l) => l.report && l.report.status !== "current").length;
  status(`${launchers.length} launcher designs · ${n} reported${stale ? ` · ${stale} out of date` : ""}`);
}

async function runReport(design: string, force: boolean): Promise<void> {
  const l = launchers.find((x) => x.name === design);
  const placement = (l?.report?.placement as object | undefined) ?? { start: "red-hive" };
  try {
    const r = await post<{ job?: string; file?: string; reused?: boolean }>("/api/launcher/report", { design, placement, seed: 1, force });
    if (r.reused) {
      status(`${design}: the saved report is current (same design and simulator), so it was not run again.`);
      await load();
      return;
    }
    await pollJobs();
  } catch (e) {
    status(`${design}: ${(e as Error).message}`);
  }
}

let polling = false;
async function pollJobs(): Promise<void> {
  jobs = await get<Job[]>("/api/launcher/jobs");
  render();
  if (polling) return;
  polling = true;
  try {
    for (;;) {
      const active = jobs.some((j) => j.state === "queued" || j.state === "running");
      if (!active) break;
      await new Promise((res) => setTimeout(res, 1000));
      const before = new Set(jobs.filter((j) => j.state === "done").map((j) => j.id));
      jobs = await get<Job[]>("/api/launcher/jobs");
      if (jobs.some((j) => j.state === "done" && !before.has(j.id))) launchers = await get<LauncherEntry[]>("/api/launcher/designs");
      render();
    }
  } finally {
    polling = false;
  }
}

async function load(): Promise<void> {
  [launchers, jobs] = await Promise.all([get<LauncherEntry[]>("/api/launcher/designs"), get<Job[]>("/api/launcher/jobs")]);
  render();
  if (jobs.some((j) => j.state === "queued" || j.state === "running")) void pollJobs();
}

load().catch((e) => status((e as Error).message));
