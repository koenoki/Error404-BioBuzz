/**
 * Optimization dashboard (R-UI4): progress across batches, leaderboard with code diffs, and
 * per-scenario results with filter/sort and links into the replay viewer.
 */

interface Summary {
  n: number;
  mean: number;
  se: number;
  worst10: number;
  min: number;
  max: number;
  tipRate: number;
  parkRate: number;
  leaveRate: number;
  crashRate: number;
  violationRate: number;
  crossRate: number;
  simErrors: number;
}
interface Batch {
  id: number;
  variant: string;
  setName: string;
  setSha: string;
  n: number;
  started: string;
  wallS: number;
  summary: Summary;
  current?: boolean;
  base?: string | null;
}
interface BoardEntry {
  variant: string;
  base: string | null;
  batch: Batch;
  summary: Summary;
  vsBase: { n: number; mean: number; se: number; wins: number; losses: number } | null;
  diffLines: number | null;
}
interface Run {
  id: number;
  scenarioId: string;
  startName: string;
  autoPoints: number;
  leave: boolean;
  park: boolean;
  tips: number;
  crashed: string | null;
  violations: string[];
  startViolations: string[];
  collisions: number;
  crossedCenter: boolean;
  shotsFired: number;
  shotsInCell: number;
  replay: string | null;
  scenario: { batteryV: number; frictionScale: number; initWaitS: number; tipMassKg: number };
}

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const f1 = (x: number) => (Number.isFinite(x) ? x.toFixed(1) : "–");
const pct = (x: number) => `${Math.round(x * 100)}%`;
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
const css = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

async function get<T>(url: string): Promise<T | null> {
  const r = await fetch(url);
  if (!r.ok) return null;
  return (await r.json()) as T;
}

const state = { set: new URLSearchParams(location.search).get("set") ?? "train", variant: new URLSearchParams(location.search).get("variant") };

// ------------------------------------------------------------------------------------------ tooltip

const tip = $("tooltip");
function showTip(html: string, x: number, y: number) {
  tip.innerHTML = html;
  tip.hidden = false;
  const r = tip.getBoundingClientRect();
  tip.style.left = `${Math.min(window.innerWidth - r.width - 8, x + 12)}px`;
  tip.style.top = `${Math.max(8, y - r.height - 10)}px`;
}
const hideTip = () => (tip.hidden = true);

// ------------------------------------------------------------------------------------- sortable table

interface Col<T> {
  key: string;
  label: string;
  left?: boolean;
  value: (r: T) => number | string;
  html?: (r: T) => string;
  title?: string;
}

function renderTable<T>(table: HTMLTableElement, cols: Col<T>[], rows: T[], sort: { key: string; dir: 1 | -1 }, onSort: () => void, onRow?: (r: T, tr: HTMLTableRowElement) => void) {
  const col = cols.find((c) => c.key === sort.key) ?? cols[0]!;
  const sorted = [...rows].sort((a, b) => {
    const x = col.value(a);
    const y = col.value(b);
    return (typeof x === "number" && typeof y === "number" ? x - y : String(x).localeCompare(String(y))) * sort.dir;
  });
  table.innerHTML = "";
  const thead = table.createTHead().insertRow();
  for (const c of cols) {
    const th = document.createElement("th");
    th.textContent = c.label;
    if (c.title) th.title = c.title;
    if (c.left) th.className = "l";
    if (c.key === sort.key) th.setAttribute("aria-sort", sort.dir === 1 ? "ascending" : "descending");
    th.onclick = () => {
      if (sort.key === c.key) sort.dir = sort.dir === 1 ? -1 : 1;
      else {
        sort.key = c.key;
        sort.dir = typeof c.value(rows[0] as T) === "number" ? -1 : 1;
      }
      onSort();
    };
    thead.appendChild(th);
  }
  const body = table.createTBody();
  for (const r of sorted) {
    const tr = body.insertRow();
    for (const c of cols) {
      const td = tr.insertCell();
      if (c.left) td.className = "l";
      if (c.html) td.innerHTML = c.html(r);
      else td.textContent = String(c.value(r));
    }
    onRow?.(r, tr);
  }
}

// ------------------------------------------------------------------------------------- progress chart

function renderProgress(batches: Batch[]) {
  const host = $("progress-chart");
  const legend = $("progress-legend");
  const s1 = css("--series-1");
  const s2 = css("--series-2");
  legend.innerHTML = `
    <span class="key"><svg width="10" height="10"><circle cx="5" cy="5" r="4" fill="${s1}"/></svg>batch mean</span>
    <span class="key"><svg width="18" height="10"><line x1="0" y1="5" x2="18" y2="5" stroke="${s2}" stroke-width="2"/></svg>best mean so far</span>`;
  if (batches.length === 0) {
    host.innerHTML = `<p class="hint" style="padding:12px">No batches on this set yet.</p>`;
    $("progress-table").innerHTML = "";
    return;
  }
  const W = host.clientWidth || 900;
  const H = 260;
  const m = { l: 44, r: 120, t: 14, b: 30 };
  const ys = batches.flatMap((b) => [b.summary.mean]);
  const yMax = Math.max(5, Math.ceil((Math.max(...ys) + 2) / 5) * 5);
  const x = (i: number) => m.l + (batches.length === 1 ? (W - m.l - m.r) / 2 : (i * (W - m.l - m.r)) / (batches.length - 1));
  const y = (v: number) => H - m.b - (v / yMax) * (H - m.t - m.b);
  let svg = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Mean Autonomous points per batch, oldest first">`;
  for (let v = 0; v <= yMax; v += yMax <= 20 ? 5 : 10) svg += `<line class="grid" x1="${m.l}" x2="${W - m.r}" y1="${y(v)}" y2="${y(v)}"/><text x="${m.l - 6}" y="${y(v) + 4}" text-anchor="end">${v}</text>`;
  svg += `<text x="${m.l}" y="${H - 8}">batch 1</text><text x="${W - m.r}" y="${H - 8}" text-anchor="end">batch ${batches.length}</text>`;
  svg += `<text x="${(m.l + W - m.r) / 2}" y="${H - 8}" text-anchor="middle">batches, oldest first (mean Autonomous points)</text>`;
  // baseline reference: the first batch of a variant without a base
  const baseline = batches.find((b) => !b.base);
  if (baseline) {
    const yb = y(baseline.summary.mean);
    svg += `<line class="ref" x1="${m.l}" x2="${W - m.r}" y1="${yb}" y2="${yb}"/><text class="ref-label" x="${W - m.r + 6}" y="${yb + 4}">baseline ${f1(baseline.summary.mean)}</text>`;
  }
  // best so far (step line)
  let best = -Infinity;
  const steps: string[] = [];
  batches.forEach((b, i) => {
    best = Math.max(best, b.summary.mean);
    if (i === 0) steps.push(`M${x(0)},${y(best)}`);
    else steps.push(`H${x(i)}V${y(best)}`);
  });
  svg += `<path d="${steps.join("")}" fill="none" stroke="${s2}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>`;
  svg += `<text x="${x(batches.length - 1) + 8}" y="${y(best) - 6}">best ${f1(best)}</text>`;
  // batch dots with a surface ring, and larger hit targets
  const surface = css("--surface-1");
  batches.forEach((b, i) => {
    svg += `<circle cx="${x(i)}" cy="${y(b.summary.mean)}" r="5" fill="${s1}" stroke="${surface}" stroke-width="2"/>`;
  });
  batches.forEach((b, i) => {
    svg += `<circle class="hit" data-i="${i}" cx="${x(i)}" cy="${y(b.summary.mean)}" r="12"/>`;
  });
  svg += `</svg>`;
  host.innerHTML = svg;
  host.querySelectorAll<SVGCircleElement>("circle.hit").forEach((c) => {
    const b = batches[Number(c.dataset.i)]!;
    c.addEventListener("mousemove", (e) =>
      showTip(
        `<b>${esc(b.variant)}</b> · batch ${b.id}<br>mean ${f1(b.summary.mean)} ± ${f1(b.summary.se)} · worst 10 % ${f1(b.summary.worst10)}<br>TIP ${pct(b.summary.tipRate)} · PARK ${pct(b.summary.parkRate)} · n ${b.n}<br>${b.started.slice(0, 16).replace("T", " ")}${b.current ? "" : "<br><i>older set version</i>"}`,
        e.clientX,
        e.clientY,
      ),
    );
    c.addEventListener("mouseleave", hideTip);
    c.addEventListener("click", () => selectVariant(b.variant, b.id));
  });
  // table view of the same data
  const t = document.createElement("table");
  renderTable<Batch>(
    t,
    [
      { key: "id", label: "batch", value: (b) => b.id },
      { key: "variant", label: "variant", left: true, value: (b) => b.variant },
      { key: "mean", label: "mean", value: (b) => Number(f1(b.summary.mean)) },
      { key: "w", label: "worst 10 %", value: (b) => Number(f1(b.summary.worst10)) },
      { key: "n", label: "n", value: (b) => b.n },
      { key: "t", label: "started", left: true, value: (b) => b.started.slice(0, 16).replace("T", " ") },
    ],
    batches,
    { key: "id", dir: 1 },
    () => {},
  );
  $("progress-table").replaceChildren(t);
}

// ---------------------------------------------------------------------------------------- leaderboard

const boardSort: { key: string; dir: 1 | -1 } = { key: "mean", dir: -1 };
let board: BoardEntry[] = [];

function renderBoard() {
  const cols: Col<BoardEntry>[] = [
    { key: "variant", label: "variant", left: true, value: (e) => e.variant },
    { key: "base", label: "base", left: true, value: (e) => e.base?.split(".").pop() ?? "–" },
    { key: "n", label: "n", value: (e) => e.batch.n },
    { key: "mean", label: "mean ± se", value: (e) => e.summary.mean, html: (e) => `${f1(e.summary.mean)} <span class="hint">± ${f1(e.summary.se)}</span>` },
    { key: "w10", label: "worst 10 %", value: (e) => e.summary.worst10, html: (e) => f1(e.summary.worst10) },
    { key: "tip", label: "TIP", value: (e) => e.summary.tipRate, html: (e) => pct(e.summary.tipRate) },
    { key: "park", label: "PARK", value: (e) => e.summary.parkRate, html: (e) => pct(e.summary.parkRate) },
    { key: "leave", label: "LEAVE", value: (e) => e.summary.leaveRate, html: (e) => pct(e.summary.leaveRate) },
    {
      key: "crash",
      label: "crash",
      value: (e) => e.summary.crashRate,
      html: (e) => (e.summary.crashRate > 0 ? `<span class="status bad">${pct(e.summary.crashRate)}</span>` : "0%"),
    },
    {
      key: "viol",
      label: "violations",
      value: (e) => e.summary.violationRate,
      html: (e) => (e.summary.violationRate > 0 ? `<span class="status bad">${pct(e.summary.violationRate)}</span>` : "0%"),
    },
    {
      key: "vs",
      label: "vs base (paired)",
      value: (e) => e.vsBase?.mean ?? -1e9,
      html: (e) =>
        e.vsBase
          ? `<span class="status ${e.vsBase.mean - 2 * e.vsBase.se > 0 ? "good" : e.vsBase.mean + 2 * e.vsBase.se < 0 ? "bad" : ""}">${e.vsBase.mean >= 0 ? "+" : ""}${f1(e.vsBase.mean)} ± ${f1(e.vsBase.se)}</span>`
          : "",
      title: "Mean per-scenario difference from the base on the same scenarios; a dot marks a difference beyond 2 standard errors",
    },
    { key: "diff", label: "changed lines", value: (e) => e.diffLines ?? -1, html: (e) => (e.diffLines === null ? `<span class="hint">base</span>` : String(e.diffLines)) },
    { key: "when", label: "batch", left: true, value: (e) => e.batch.started, html: (e) => `${e.batch.id} <span class="hint">${e.batch.started.slice(5, 16).replace("T", " ")}</span>` },
  ];
  renderTable($<HTMLTableElement>("board"), cols, board, boardSort, renderBoard, (e, tr) => {
    if (e.variant === state.variant) tr.classList.add("sel");
    tr.onclick = () => selectVariant(e.variant, e.batch.id);
  });
}

// -------------------------------------------------------------------------------------------- variant

const runSort: { key: string; dir: 1 | -1 } = { key: "pts", dir: 1 };
let runs: Run[] = [];

async function selectVariant(name: string, batchId?: number) {
  state.variant = name;
  const q = new URLSearchParams(location.search);
  q.set("variant", name);
  q.set("set", state.set);
  history.replaceState(null, "", `?${q}`);
  renderBoard();
  const d = await get<{ variant: { name: string; base: string | null; diff: string | null; source: string }; notes: { created: string; text: string }[]; batches: Batch[] }>(`/api/variant/${encodeURIComponent(name)}`);
  if (!d) return;
  $("variant").hidden = false;
  $("v-title").textContent = d.variant.name;
  $("v-sub").textContent = d.variant.base ? `variant of ${d.variant.base.split(".").pop()}` : "TeamCode OpMode (baseline)";
  $("v-diff").innerHTML = d.variant.diff
    ? d.variant.diff
        .split("\n")
        .map((l) => `<span class="${l.startsWith("@@") ? "hunk" : l.startsWith("+") && !l.startsWith("+++") ? "add" : l.startsWith("-") && !l.startsWith("---") ? "del" : ""}">${esc(l)}</span>`)
        .join("\n")
    : `<span class="hint">${d.variant.base ? "no changes" : "a baseline has no base to compare with"}</span>`;
  $("v-source").textContent = d.variant.source;
  $("v-notes").innerHTML = d.notes.length ? d.notes.map((n) => `<li><time>${n.created.slice(0, 16).replace("T", " ")}</time>${esc(n.text)}</li>`).join("") : `<li class="hint">No notes yet (bun sim note ${esc(name)} "…").</li>`;
  const bsel = $<HTMLSelectElement>("f-batch");
  const own = d.batches.filter((b) => b.setName === state.set).reverse();
  bsel.innerHTML = own.map((b) => `<option value="${b.id}">${b.id} · ${b.started.slice(5, 16).replace("T", " ")} · mean ${f1(b.summary.mean)}</option>`).join("");
  const pick = batchId && own.some((b) => b.id === batchId) ? batchId : own[0]?.id;
  if (pick) bsel.value = String(pick);
  await loadRuns();
}

async function loadRuns() {
  const id = Number($<HTMLSelectElement>("f-batch").value);
  if (!id) {
    runs = [];
    renderRuns();
    return;
  }
  const d = await get<{ heldout: boolean; runs: Run[] }>(`/api/batch/${id}/runs`);
  runs = d?.runs ?? [];
  const starts = [...new Set(runs.map((r) => r.startName))].sort();
  const sel = $<HTMLSelectElement>("f-start");
  const prev = sel.value;
  sel.innerHTML = `<option value="">all</option>` + starts.map((s) => `<option>${esc(s)}</option>`).join("");
  if (starts.includes(prev)) sel.value = prev;
  if (d?.heldout) $("f-count").textContent = "held-out set: per-scenario results are not shown";
  renderRuns();
}

function problems(r: Run): string {
  const out: string[] = [];
  if (r.crashed) out.push(`crash: ${r.crashed.split("\n")[0]}`);
  out.push(...r.violations, ...r.startViolations);
  if (r.crossedCenter) out.push("crossed centre");
  if (r.collisions) out.push(`${r.collisions} collision(s)`);
  return out.join("; ");
}

function renderRuns() {
  const start = $<HTMLSelectElement>("f-start").value;
  const maxS = $<HTMLInputElement>("f-max").value;
  const onlyProblems = $<HTMLInputElement>("f-problems").checked;
  const rows = runs.filter((r) => (!start || r.startName === start) && (maxS === "" || r.autoPoints <= Number(maxS)) && (!onlyProblems || r.crashed || r.violations.length || r.startViolations.length));
  $("f-count").textContent = runs.length ? `${rows.length} of ${runs.length} runs` : "";
  const cols: Col<Run>[] = [
    { key: "scenario", label: "scenario", left: true, value: (r) => r.scenarioId },
    { key: "start", label: "start", left: true, value: (r) => r.startName },
    { key: "pts", label: "points", value: (r) => r.autoPoints },
    { key: "leave", label: "LEAVE", value: (r) => (r.leave ? 1 : 0), html: (r) => (r.leave ? "yes" : "–") },
    { key: "park", label: "PARK", value: (r) => (r.park ? 1 : 0), html: (r) => (r.park ? "yes" : "–") },
    { key: "tips", label: "TIPs", value: (r) => r.tips },
    { key: "shots", label: "in cell / shots", value: (r) => r.shotsInCell, html: (r) => `${r.shotsInCell} / ${r.shotsFired}` },
    { key: "batt", label: "battery V", value: (r) => r.scenario.batteryV, html: (r) => r.scenario.batteryV.toFixed(2) },
    { key: "fric", label: "friction ×", value: (r) => r.scenario.frictionScale, html: (r) => r.scenario.frictionScale.toFixed(2) },
    { key: "tip", label: "tip kg", value: (r) => r.scenario.tipMassKg, html: (r) => r.scenario.tipMassKg.toFixed(3) },
    { key: "prob", label: "problems", left: true, value: (r) => problems(r), html: (r) => (problems(r) ? `<span class="status bad">${esc(problems(r))}</span>` : "") },
    { key: "replay", label: "replay", left: true, value: (r) => r.replay ?? "", html: (r) => (r.replay ? `<a href="/match?replay=${encodeURIComponent(r.replay)}" target="_blank">open</a>` : "–") },
  ];
  renderTable($<HTMLTableElement>("runs"), cols, rows, runSort, renderRuns);
}

// ------------------------------------------------------------------------------------------- wiring

document.querySelectorAll<HTMLButtonElement>(".tabs button").forEach((b) =>
  b.addEventListener("click", () => {
    document.querySelectorAll<HTMLButtonElement>(".tabs button").forEach((x) => x.setAttribute("aria-selected", String(x === b)));
    document.querySelectorAll<HTMLElement>("[data-panel]").forEach((p) => (p.hidden = p.dataset.panel !== b.dataset.tab));
  }),
);
for (const id of ["f-start", "f-max", "f-problems"]) $(id).addEventListener("input", renderRuns);
$("f-batch").addEventListener("change", loadRuns);
$("progress-as-table").addEventListener("click", (e) => {
  const b = e.currentTarget as HTMLButtonElement;
  const table = b.getAttribute("aria-pressed") !== "true";
  b.setAttribute("aria-pressed", String(table));
  b.textContent = table ? "Chart" : "Table";
  $("progress-chart").hidden = table;
  $("progress-table").hidden = !table;
});

let lastBatches: Batch[] = [];
window.addEventListener("resize", () => renderProgress(lastBatches));

async function load() {
  const sets = (await get<{ name: string; heldout: boolean; count: number; sha: string }[]>("/api/sets")) ?? [];
  const sel = $<HTMLSelectElement>("set");
  sel.innerHTML = sets.map((s) => `<option value="${esc(s.name)}">${esc(s.name)}${s.heldout ? " (held out)" : ""}</option>`).join("");
  if (sets.some((s) => s.name === state.set)) sel.value = state.set;
  const info = sets.find((s) => s.name === state.set);
  $("set-info").textContent = info ? `${info.count} scenarios · version ${info.sha}` : "";
  const b = await get<BoardEntry[]>(`/api/leaderboard?set=${encodeURIComponent(state.set)}`);
  const empty = $("empty");
  if (!b) {
    empty.hidden = false;
    empty.textContent = "No results yet. Run `bun sim batch AutonomousUseThisCode` to start.";
    board = [];
  } else {
    empty.hidden = true;
    board = b;
  }
  renderBoard();
  lastBatches = ((await get<Batch[]>(`/api/progress?set=${encodeURIComponent(state.set)}`)) ?? []).filter((x) => x.current);
  renderProgress(lastBatches);
  if (state.variant && board.some((e) => e.variant === state.variant)) await selectVariant(state.variant);
  else $("variant").hidden = true;
}

$("set").addEventListener("change", (e) => {
  state.set = (e.target as HTMLSelectElement).value;
  load();
});

load();
