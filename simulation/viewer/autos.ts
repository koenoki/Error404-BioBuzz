/**
 * Autos page: each auto's code versions on a bot and how each scores on the scenario set
 * (API: viewer/sims/autos-api.ts). A version opens to its runs (click one to watch it in the match
 * viewer), its changes against another version, and its source.
 * URL: ?robot=<bot>&open=<auto class or fqn>|<version prefix> opens a version.
 */
export {};

interface Summary {
  n: number;
  mean: number;
  se: number;
  worst10: number;
  tipRate: number;
  parkRate: number;
  crashRate: number;
  foulRate: number;
  meanFoulPoints: number;
}
interface Version {
  id: string;
  known: boolean;
  stored: boolean;
  current: boolean;
  commit: string | null;
  dirty: boolean;
  firstSeen: string | null;
  lastSeen: string | null;
  score: { batchId: number; setName: string; finished: string; summary: Summary; stale: string | null } | null;
  singleRuns: { n: number; mean: number | null };
  vsBest?: { mean: number; se: number; n: number; wins: number; losses: number };
}
interface Auto {
  fqn: string;
  short: string;
  name: string;
  disabled: boolean;
  robots: string[];
  ok: boolean;
  errors: string[];
  current: string | null;
  versions: Version[];
  best: string | null;
}
interface Job {
  id: number;
  fqn: string;
  robot: string;
  version: string;
  state: "queued" | "running" | "done" | "error";
  done: number;
  total: number;
  error: string | null;
}
interface ScoredRun {
  scenarioId: string;
  startName: string;
  seed: number;
  score: number;
  autoPoints: number;
  tips: number;
  park: boolean;
  leave: boolean;
  crashed: string | null;
  replay: string | null;
}
interface SingleRun {
  id: number;
  created: string;
  scenarioId: string;
  startName: string;
  seed: number;
  score: number;
  tips: number;
  park: boolean;
  crashed: string | null;
  replay: string | null;
}

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
const f1 = (x: number) => (Number.isFinite(x) ? x.toFixed(1) : "–");
const pct = (x: number) => `${Math.round(x * 100)}%`;
const shortId = (id: string) => (id.startsWith("src:") ? `file ${id.slice(4, 12)}` : id.slice(0, 8));
const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }) : "–");
const classSimple = (fqn: string) => fqn.slice(fqn.lastIndexOf(".") + 1);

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

let autos: Auto[] = [];
let jobs: Job[] = [];
/** The open version: "fqn|version". */
let open: string | null = null;
/** Autos (fqn) showing all their versions; the others show only the latest (versions[0]: current, else last run). */
const expanded = new Set<string>();
let setInfo = { name: "train", count: 48 };
const robot = () => $<HTMLSelectElement>("robot").value;
const status = (t: string) => ($("status").textContent = t);

function jobFor(fqn: string, version: string): Job | undefined {
  return [...jobs].reverse().find((j) => j.fqn === fqn && j.version === version && j.robot === robot());
}

function badges(a: Auto, v: Version): string {
  const b: string[] = [];
  if (v.current) b.push(`<span class="badge current" title="The Autonomous's code on disk now">current</span>`);
  if (a.best === v.id) b.push(`<span class="badge best" title="Best current score of this Autonomous">best</span>`);
  if (v.dirty && v.known) b.push(`<span class="badge" title="Some of its files differed from the commit (or are not in git)">uncommitted</span>`);
  if (!v.known) b.push(`<span class="badge" title="A batch from before code versions were recorded: only the Autonomous's own file is known, so it can be diffed but not run again">before versioning</span>`);
  return b.join("");
}

function scoreCells(a: Auto, v: Version): string {
  const s = v.score;
  if (!s) return `<td class="sc l" colspan="6"><span class="hint">not scored</span></td>`;
  const st = s.stale ? ` title="Out of date: ${esc(s.stale)}. Score it again for a current score."` : "";
  return `<td class="sc"${st}>${f1(s.summary.mean)} ± ${f1(s.summary.se)}${s.stale ? " *" : ""}</td>
    <td class="m">${f1(s.summary.worst10)}</td>
    <td class="m">${pct(s.summary.tipRate)}</td>
    <td class="m">${pct(s.summary.parkRate)}</td>
    <td class="m" title="Runs with a G407 MAJOR FOUL; mean foul points ${f1(s.summary.meanFoulPoints ?? 0)}">${pct(s.summary.foulRate ?? 0)}</td>
    <td class="m">${pct(s.summary.crashRate)}</td>`;
}

function vsBestCell(v: Version): string {
  if (!v.vsBest) return `<td class="m">–</td>`;
  const d = v.vsBest;
  const cls = d.mean > d.se * 2 ? "pos" : d.mean < -d.se * 2 ? "neg" : "";
  return `<td class="m ${cls}" title="Paired over the same ${d.n} scenarios: better in ${d.wins}, worse in ${d.losses}">${d.mean >= 0 ? "+" : ""}${f1(d.mean)} ± ${f1(d.se)}</td>`;
}

function actions(a: Auto, v: Version): string {
  const runnable = v.current || (v.known && v.stored);
  const j = jobFor(a.fqn, v.id);
  const out: string[] = [];
  if (j && (j.state === "queued" || j.state === "running")) out.push(`<progress max="${j.total}" value="${j.done}"></progress> <span class="hint">${j.state === "queued" ? "queued" : `${j.done}/${j.total}`}</span>`);
  else if (runnable && (!v.score || v.score.stale)) out.push(`<button data-act="score" title="Run the ${setInfo.count} ${esc(setInfo.name)} scenarios on this version">${v.score ? "Score again" : "Score"}</button>`);
  const key = `${a.fqn}|${v.id}`;
  out.push(`<button data-act="open" aria-expanded="${open === key}">${open === key ? "Close" : "Details"}</button>`);
  return out.join("");
}

function render(): void {
  const root = $("autos");
  if (!autos.length) {
    root.innerHTML = `<p class="hint">No autonomous OpModes for ${esc(robot())}: assign them in simulation/configs/opmode-robots.yaml.</p>`;
    return;
  }
  root.innerHTML = autos
    .map((a) => {
      const head = `<h2>${esc(a.short.replace(/^autonomous\./, ""))} ${a.name && a.name !== classSimple(a.fqn) ? `<span class="disp">"${esc(a.name)}"</span>` : ""}
        ${a.robots.length ? "" : `<span class="badge warn" title="Not in configs/opmode-robots.yaml: listed under every bot">bot not set</span>`}
        ${a.disabled ? `<span class="badge">disabled</span>` : ""}
        ${a.ok ? "" : `<span class="badge warn">does not translate</span>`}</h2>`;
      const errs = a.ok ? "" : `<div class="errors">${esc(a.errors.slice(0, 8).join("\n"))}${a.errors.length > 8 ? `\n… ${a.errors.length - 8} more (bun sim translate ${esc(a.short)})` : ""}</div>`;
      const showAll = expanded.has(a.fqn);
      const older = a.versions.length - 1;
      const rows = (showAll ? a.versions : a.versions.slice(0, 1))
        .map((v) => {
          const key = `${a.fqn}|${v.id}`;
          const single = v.singleRuns.n ? `${v.singleRuns.n} <span class="hint">(mean ${f1(v.singleRuns.mean ?? NaN)})</span>` : "–";
          const row = `<tr data-fqn="${esc(a.fqn)}" data-version="${esc(v.id)}" class="${v.score?.stale ? "stale" : ""} ${open === key ? "open" : ""}">
            <td class="l ver" title="${esc(v.id)}">${esc(shortId(v.id))}${badges(a, v)}</td>
            <td class="l">${v.commit ? `<span title="${esc(v.commit)}">${esc(v.commit.slice(0, 7))}</span>` : "–"}</td>
            <td class="l">${when(v.lastSeen)}</td>
            ${scoreCells(a, v)}
            ${vsBestCell(v)}
            <td>${single}</td>
            <td class="actions">${actions(a, v)}</td>
          </tr>`;
          return open === key ? row + `<tr class="detail"><td colspan="13" id="detail"></td></tr>` : row;
        })
        .join("");
      const table = a.versions.length
        ? `<div class="table-wrap"><table class="versions">
          <thead><tr><th class="l">Version</th><th class="l">Commit</th><th class="l">Last run</th><th>Score</th><th>Worst 10%</th><th>TIP</th><th>PARK</th><th>Fouls</th><th>Crash</th><th>vs best</th><th>Single runs</th><th></th></tr></thead>
          <tbody>${rows}</tbody></table></div>${
            older > 0
              ? `<button class="more" data-fqn="${esc(a.fqn)}" aria-expanded="${showAll}">${showAll ? "Less" : `More (${older} older version${older === 1 ? "" : "s"})`}</button>`
              : ""
          }`
        : "";
      return `<section class="auto">${head}${errs}${table}</section>`;
    })
    .join("");
  for (const tr of root.querySelectorAll<HTMLTableRowElement>("tr[data-version]")) {
    const fqn = tr.dataset.fqn!;
    const id = tr.dataset.version!;
    tr.querySelector<HTMLButtonElement>('[data-act="score"]')?.addEventListener("click", () => score(fqn, id));
    tr.querySelector<HTMLButtonElement>('[data-act="open"]')?.addEventListener("click", () => {
      open = open === `${fqn}|${id}` ? null : `${fqn}|${id}`;
      render();
    });
  }
  for (const b of root.querySelectorAll<HTMLButtonElement>("button.more")) {
    b.addEventListener("click", () => {
      const fqn = b.dataset.fqn!;
      if (expanded.has(fqn)) {
        expanded.delete(fqn);
        // close an open older version that is now hidden
        if (open?.startsWith(`${fqn}|`) && autos.find((x) => x.fqn === fqn)?.versions[0]?.id !== open.slice(fqn.length + 1)) open = null;
      } else expanded.add(fqn);
      render();
    });
  }
  if (open) void renderDetail();
}

function diffHtml(diff: string): string {
  if (!diff) return `<span class="hint">No differences.</span>`;
  return diff
    .split("\n")
    .map((l) => `<span class="${l.startsWith("@@") ? "hunk" : l.startsWith("+") && !l.startsWith("+++") ? "add" : l.startsWith("-") && !l.startsWith("---") ? "del" : ""}">${esc(l)}</span>`)
    .join("\n");
}

const replayLink = (r: { replay: string | null }) => (r.replay ? `/match?replay=${encodeURIComponent(r.replay)}` : null);

async function renderDetail(): Promise<void> {
  const cell = document.getElementById("detail");
  if (!cell || !open) return;
  const [fqn, id] = open.split("|") as [string, string];
  const a = autos.find((x) => x.fqn === fqn)!;
  const v = a.versions.find((x) => x.id === id)!;
  const others = a.versions.filter((x) => x.id !== id);
  const runnable = v.current || (v.known && v.stored);
  const rerun = runnable
    ? `<div class="row"><button id="rerun">▶ Run this version once</button> <span class="hint">from its ${v.current ? "TeamCode source" : "stored copy"}, at the Autonomous's default start; opens in the match viewer</span></div>`
    : `<div class="row hint">${v.known ? "Its source was not kept, so it cannot be run again." : "Only the Autonomous's own file is known for this version, so it cannot be run again."}</div>`;
  cell.innerHTML = `${rerun}
    <h3>Scored runs ${v.score ? `<span class="hint">(${v.score.summary.n} ${esc(v.score.setName)} scenarios, worst first${v.score.stale ? `; out of date: ${esc(v.score.stale)}` : ""}; click one to watch it)</span>` : ""}</h3>
    <div id="d-scored">${v.score ? "loading…" : `<span class="hint">Not scored yet.</span>`}</div>
    <h3>Single runs <span class="hint">(Simulate in the match viewer, bun sim run; not part of the score)</span></h3>
    <div id="d-single">loading…</div>
    <h3>Changes</h3>
    <div class="row">${others.length ? `Compared with <select id="d-against">${others.map((o) => `<option value="${esc(o.id)}">${esc(shortId(o.id))}${o.current ? " (current)" : ""}${a.best === o.id ? " (best)" : ""}</option>`).join("")}</select>` : `<span class="hint">No other version to compare with.</span>`}</div>
    <pre class="code" id="d-diff" ${others.length ? "" : "hidden"}></pre>
    <h3>Source</h3>
    <pre class="code" id="d-source">loading…</pre>`;

  $<HTMLButtonElement>("rerun")?.addEventListener("click", async (e) => {
    const b = e.target as HTMLButtonElement;
    b.disabled = true;
    status(`running ${classSimple(fqn)} version ${shortId(id)} on ${robot()}…`);
    try {
      const r = await post<{ replay: string }>("/api/match/run", { robot: robot(), opmode: fqn, version: id });
      location.href = `/match?replay=${encodeURIComponent(r.replay)}&robot=${encodeURIComponent(robot())}&opmode=${encodeURIComponent(fqn)}`;
    } catch (err) {
      status(`could not run it: ${(err as Error).message.split("\n")[0]}`);
      b.disabled = false;
    }
  });

  const q = (o: Record<string, string>) => new URLSearchParams(o).toString();
  try {
    const runs = await get<{ scored: ScoredRun[]; single: SingleRun[] }>(`/api/autos/runs?${q({ fqn, robot: robot(), version: id, ...(v.score ? { batch: String(v.score.batchId) } : {}) })}`);
    if (v.score) {
      $("d-scored").innerHTML = `<div class="table-wrap runs"><table><thead><tr><th class="l">Scenario</th><th class="l">Start</th><th>Score</th><th>AUTO pts</th><th>TIPs</th><th>PARK</th><th>LEAVE</th><th class="l">Crash</th></tr></thead><tbody>${runs.scored
        .map(
          (r) => `<tr class="${r.replay ? "click" : ""}" data-href="${esc(replayLink(r) ?? "")}"><td class="l">${esc(r.scenarioId)}</td><td class="l">${esc(r.startName)}</td><td>${r.score}</td><td>${r.autoPoints}</td><td>${r.tips}</td><td>${r.park ? "yes" : "no"}</td><td>${r.leave ? "yes" : "no"}</td><td class="l">${r.crashed ? `<span class="status bad" title="${esc(r.crashed)}">crashed</span>` : ""}</td></tr>`,
        )
        .join("")}</tbody></table></div>`;
    }
    $("d-single").innerHTML = runs.single.length
      ? `<div class="table-wrap runs"><table><thead><tr><th class="l">When</th><th class="l">Start</th><th>Seed</th><th>Score</th><th>TIPs</th><th>PARK</th><th class="l">Crash</th></tr></thead><tbody>${runs.single
          .map(
            (r) => `<tr class="${r.replay ? "click" : ""}" data-href="${esc(replayLink(r) ?? "")}"><td class="l">${when(r.created)}</td><td class="l">${esc(r.startName)}</td><td>${r.seed}</td><td>${r.score}</td><td>${r.tips}</td><td>${r.park ? "yes" : "no"}</td><td class="l">${r.crashed ? `<span class="status bad" title="${esc(r.crashed)}">crashed</span>` : ""}</td></tr>`,
          )
          .join("")}</tbody></table></div>`
      : `<span class="hint">None.</span>`;
    for (const tr of cell.querySelectorAll<HTMLTableRowElement>("tr.click")) tr.addEventListener("click", () => (location.href = tr.dataset.href!));
  } catch (e) {
    $("d-scored").textContent = $("d-single").textContent = (e as Error).message;
  }

  const showDiff = async () => {
    const against = $<HTMLSelectElement>("d-against")?.value;
    if (!against) return;
    $("d-diff").textContent = "loading…";
    try {
      const d = await get<{ diff: string }>(`/api/autos/diff?${q({ fqn, a: against, b: id })}`);
      $("d-diff").innerHTML = diffHtml(d.diff);
    } catch (e) {
      $("d-diff").textContent = (e as Error).message;
    }
  };
  const sel = document.getElementById("d-against") as HTMLSelectElement | null;
  if (sel) {
    // default: the version before this one (the next in the list), else the first other
    const idx = a.versions.findIndex((x) => x.id === id);
    sel.value = a.versions[idx + 1]?.id ?? others[0]!.id;
    sel.onchange = showDiff;
    void showDiff();
  }
  try {
    const s = await get<{ files: Record<string, string> }>(`/api/autos/source?${q({ fqn, version: id })}`);
    const files = Object.entries(s.files);
    $("d-source").textContent = files.length ? files.map(([p, t]) => `// ===== ${p}\n${t}`).join("\n") : "(not kept)";
  } catch (e) {
    $("d-source").textContent = (e as Error).message;
  }
}

async function score(fqn: string, version: string): Promise<void> {
  try {
    const r = await post<{ job: Job }>("/api/autos/score", { fqn, robot: robot(), version });
    jobs.push(r.job);
    render();
    void pollJobs();
  } catch (e) {
    status(`could not score it: ${(e as Error).message.split("\n")[0]}`);
  }
}

let polling = false;
async function pollJobs(): Promise<void> {
  if (polling) return;
  polling = true;
  try {
    for (;;) {
      const before = new Map(jobs.map((j) => [j.id, j.state]));
      jobs = await get<Job[]>("/api/autos/jobs");
      const finished = jobs.filter((j) => (j.state === "done" || j.state === "error") && before.get(j.id) && before.get(j.id) !== j.state);
      for (const j of finished.filter((x) => x.state === "error")) status(`scoring ${classSimple(j.fqn)} ${shortId(j.version)} failed: ${(j.error ?? "").split("\n")[0]}`);
      if (finished.length) await load(false);
      else updateProgress();
      if (!jobs.some((j) => j.state === "queued" || j.state === "running")) break;
      await new Promise((r) => setTimeout(r, 1500));
    }
  } finally {
    polling = false;
  }
}

/** Refreshes only the progress bars (re-rendering would reset the open details). */
function updateProgress(): void {
  for (const tr of document.querySelectorAll<HTMLTableRowElement>("tr[data-version]")) {
    const j = jobFor(tr.dataset.fqn!, tr.dataset.version!);
    const p = tr.querySelector("progress");
    if (j && p) {
      p.value = j.done;
      p.max = j.total;
      p.nextElementSibling!.textContent = j.state === "queued" ? "queued" : `${j.done}/${j.total}`;
    }
  }
}

async function load(showLoading = true): Promise<void> {
  if (showLoading) status(`loading ${robot()}'s Autonomous OpModes (translating each to find its current version)…`);
  try {
    autos = await get<Auto[]>(`/api/autos?robot=${encodeURIComponent(robot())}`);
    status("");
  } catch (e) {
    autos = [];
    status(`could not load the Autonomous OpModes: ${(e as Error).message}`);
  }
  $<HTMLAnchorElement>("to-match").href = `/match?robot=${encodeURIComponent(robot())}`;
  render();
}

async function main(): Promise<void> {
  const opts = await get<{ robots: { name: string; description: string }[]; set: { name: string; count: number } }>("/api/autos/options");
  setInfo = opts.set;
  $("set-info").textContent = `scores: ${opts.set.count} ${opts.set.name} scenarios`;
  const sel = $<HTMLSelectElement>("robot");
  for (const r of opts.robots) {
    const o = new Option(r.name, r.name);
    o.title = r.description;
    sel.append(o);
  }
  const names = opts.robots.map((r) => r.name);
  const want = [new URLSearchParams(location.search).get("robot"), localStorage.getItem("sim.robot"), "two-shooter-bot"].find((n) => n && names.includes(n));
  sel.value = want ?? names[0] ?? "";
  sel.onchange = () => {
    localStorage.setItem("sim.robot", sel.value);
    open = null;
    expanded.clear();
    void load();
  };
  jobs = await get<Job[]>("/api/autos/jobs");
  // ?open=<fqn or class name>|<version>: open that version's details
  const openParam = new URLSearchParams(location.search).get("open");
  await load();
  if (openParam) {
    const [name, ver] = openParam.split("|");
    const a = autos.find((x) => x.fqn === name || classSimple(x.fqn) === name);
    const v = a?.versions.find((x) => x.id === ver || (ver && x.id.startsWith(ver))) ?? (a && !ver ? a.versions[0] : undefined);
    if (a && v) {
      open = `${a.fqn}|${v.id}`;
      if (v !== a.versions[0]) expanded.add(a.fqn);
      render();
    }
  }
  if (jobs.some((j) => j.state === "queued" || j.state === "running")) void pollJobs();
}

void main();
