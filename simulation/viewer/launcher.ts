/**
 * Launcher page (/launcher/design?design=<name>&run=<file>), opened from the launchers list
 * (/launcher, viewer/launchers.ts): set up and run a study of this launcher (or open one of its
 * saved runs), then the hit rate against
 * flywheel speed, where the misses go, example shots inside the launcher and in flight, and the
 * per-speed numbers. An angle study (around the HIVE, aiming by turning the robot or the turret)
 * shows the best rate and the spin at the CELL against bearing. A reliability report recommends the
 * flywheel speed per element, fired as the robot code fires, and shows what the estimates change.
 */
import type { SpeedResult, SweepResult } from "../src/launcher/sweep.ts";
import type { AngleRow, AnglesResult } from "../src/launcher/angles.ts";
import type { ElementReport, LauncherReport } from "../src/launcher/report.ts";
import type { Outcome } from "../src/launcher/shot.ts";
import type { LauncherEntry, LauncherRunEntry, RunSummary } from "../src/batch/launcher-runs.ts";

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
const css = (v: string) => getComputedStyle(document.body).getPropertyValue(v).trim();
const IN = 0.0254;

interface DesignInfo {
  name: string;
  description: string;
  elements: string[];
  source: string;
  parts: { name: string; material: string; massG: number; massFrom: string; wheel: string | null; contact: boolean }[];
  wheels: { name: string; motor: string; ticksPerRev: number | null; link: { to: string; k: number } | null; ratio: number; inertiaKgMm2: number; axis: { x: number; y: number; z: number }; cylinders: { part: string; center: number[]; radius: number; width: number; material: string }[] }[];
  feed: { pos: { x: number; y: number; z: number } };
  servos: { name: string; servo: string; stallNm: number; motion: string; positions: Record<string, number>; cadPosition: number; parts: string[] }[];
  switchS: number | null;
  turret: { servo: string; ratio: number; limitsDeg: [number, number]; feedTurns: boolean; backlashDeg: number } | null;
  mount: { yawDeg?: number };
  control: { targetTps: number; gateAtFraction: number; gateDelayS: number; burst: number } | null;
  gaps: { element: string; ballDiaMm: number; minGapMm: number | null; squeezeMm: number | null; rollerSqueezeMm: number | null; pinchDeg: [number, number] | null }[];
  calibration: Record<string, number>;
  warnings: string[];
  surfacePerTps: number;
  tris: number[];
  trisShown: number;
  trisTotal: number;
}

/** Outcome groups for the stacked bars (5 categorical slots, fixed order). */
const GROUPS: { key: string; label: string; color: string; of: Outcome[] }[] = [
  { key: "scored", label: "scored", color: "--o-scored", of: ["scored"] },
  { key: "rim", label: "rim or bounced out", color: "--o-rim", of: ["rim-out", "bounced-out"] },
  { key: "low", label: "low or short", color: "--o-low", of: ["low", "short"] },
  { key: "high", label: "high", color: "--o-high", of: ["high"] },
  { key: "other", label: "wide, other CELL, jam, dropped", color: "--o-other", of: ["wide", "hive", "jam", "dropped"] },
];
const MISSES: Outcome[] = ["bounced-out", "rim-out", "low", "high", "short", "wide", "hive", "jam", "dropped"];
const groupOf = (o: Outcome) => GROUPS.find((g) => g.of.includes(o))!;

let designs: LauncherEntry[] = [];
let runs: LauncherRunEntry[] = [];
let info: DesignInfo | null = null;
let result: SweepResult | null = null;
let anglesResult: AnglesResult | null = null;
let reportResult: LauncherReport | null = null;
let reportShown: ElementReport | null = null;
let selected = 0;

// ------------------------------------------------------------------ setup form

async function getJson<T>(url: string): Promise<T> {
  const r = await fetch(url);
  const j = await r.json();
  if (!r.ok) throw new Error(j.error ?? r.statusText);
  return j as T;
}

async function loadDesign(name: string): Promise<void> {
  $("error").hidden = true;
  try {
    info = await getJson<DesignInfo>(`/api/launcher/designs/${encodeURIComponent(name)}`);
  } catch (e) {
    info = null;
    showError((e as Error).message);
    return;
  }
  $("design-desc").textContent = `${info.description} · ${info.source}`;
  $<HTMLSelectElement>("element").innerHTML = info.elements.map((e) => `<option>${e}</option>`).join("");
  const parts = info.parts.map((p) => `<tr><td class="l">${esc(p.name)}</td><td class="l">${esc(p.material)}</td><td>${p.massG.toFixed(1)} g</td><td class="l">${p.massFrom}${p.wheel ? ` · spins (${esc(p.wheel)})` : ""}${p.contact ? "" : " · no contact"}</td></tr>`).join("");
  const wheels = info.wheels
    .map((w) => `<p>${esc(w.name)}: ${esc(w.motor)}, ratio ${w.ratio}, inertia ${w.inertiaKgMm2} kg·mm² · ${w.cylinders.map((c) => `${(c.radius * 2000).toFixed(0)} mm × ${(c.width * 1000).toFixed(0)} mm ${esc(c.material)}`).join(", ")}</p>`)
    .join("");
  const cal = Object.keys(info.calibration).length ? `<p>calibration: ${esc(JSON.stringify(info.calibration))}</p>` : `<p class="hint">not calibrated yet (bun sim launcher fit)</p>`;
  const servos = info.servos
    .map((sv) => `<p>servo ${esc(sv.name)}: ${esc(sv.servo)} (stall ${sv.stallNm.toFixed(2)} N·m), ${sv.motion}s ${esc(sv.parts.join(", "))}; ${Object.entries(sv.positions).map(([e, v]) => `${esc(e)} ${v}`).join(", ")}</p>`)
    .join("");
  const sw = info.switchS !== null && info.servos.length ? `<p>switching elements: ${info.switchS.toFixed(2)} s</p>` : "";
  const gaps = info.gaps
    .map((g) => `<p>gap (${esc(g.element)}, ${g.ballDiaMm.toFixed(1)} mm ball): ${g.minGapMm === null ? "nothing faces the wheel" : `${g.minGapMm.toFixed(1)} mm → squeeze ${g.squeezeMm!.toFixed(1)} mm${g.rollerSqueezeMm !== null ? `, ${g.rollerSqueezeMm.toFixed(1)} mm at the rollers` : ""}${g.pinchDeg ? `, from ${g.pinchDeg[0]}° to ${g.pinchDeg[1]}° from up` : ", not squeezed anywhere"}`}</p>`)
    .join("");
  const c = info.control;
  const control = c ? `<p>robot code: target ${c.targetTps} ticks/s, gate at ${Math.round(c.gateAtFraction * 100)} %, ${c.burst} balls back to back</p>` : "";
  const t = info.turret;
  const turret = t ? `<p>turret: ${esc(t.servo)} × ${t.ratio}, ${t.limitsDeg[0]}° to ${t.limitsDeg[1]}°, feed ${t.feedTurns ? "turns with it" : "fixed"}, backlash ${t.backlashDeg}°</p>` : "";
  $("design-info").innerHTML = `<table><tbody>${parts}</tbody></table>${wheels}${gaps}${control}${servos}${sw}${turret}${cal}${info.warnings.map((w) => `<p class="warn">⚠ ${esc(w)}</p>`).join("")}`;
  const tw = $<HTMLInputElement>("tw-turret");
  tw.disabled = !t;
  if (!t) tw.checked = false;
  $("tw-turret-note").textContent = t ? "" : "(no turret)";
  speedHint();
}

function speedHint(): void {
  if (!info) return;
  const w = info.wheels.find((x) => x.ticksPerRev !== null);
  if (!w || !w.ticksPerRev) return;
  const f = Number($<HTMLInputElement>("from").value), t = Number($<HTMLInputElement>("to").value);
  const rpm = (tps: number) => ((tps / w.ticksPerRev!) * 60 * w.ratio).toFixed(0);
  $("speed-hint").textContent = `wheel ${rpm(f)}–${rpm(t)} rpm, surface ${(f * info.surfacePerTps).toFixed(1)}–${(t * info.surfacePerTps).toFixed(1)} m/s`;
}

function showError(msg: string): void {
  $("error").textContent = msg;
  $("error").hidden = false;
}

async function runSweep(ev: Event): Promise<void> {
  ev.preventDefault();
  $("error").hidden = true;
  const num = (id: string) => Number($<HTMLInputElement>(id).value);
  const speeds: number[] = [];
  for (let v = num("from"); v <= num("to") + 1e-9 && speeds.length < 61; v += Math.max(1, num("step"))) speeds.push(Math.round(v));
  const place = (document.querySelector('input[name="place"]:checked') as HTMLInputElement).value;
  const placement = place === "start" ? { start: $<HTMLSelectElement>("start").value } : { alliance: "red", distanceIn: num("distance"), lateralIn: num("lateral") };
  const study = studyKind();
  const bearings: number[] = [];
  for (let b = num("b-from"); b <= num("b-to") + 1e-9 && bearings.length < 26; b += Math.max(1, num("b-step"))) bearings.push(b);
  const turnWith = [...($<HTMLInputElement>("tw-robot").checked ? ["robot"] : []), ...($<HTMLInputElement>("tw-turret").checked ? ["turret"] : [])];
  if (study === "angles" && !turnWith.length) return showError("Pick at least one way to aim (robot or turret).");
  const design = $<HTMLSelectElement>("design").value;
  const element = $<HTMLSelectElement>("element").value;
  const burst = $<HTMLInputElement>("burst").value ? num("burst") : undefined;
  const firing = $<HTMLSelectElement>("firing").value || undefined;
  const body =
    study === "angles"
      ? { design, element, alliance: "red", distanceIn: num("distance"), bearings, turnWith, speeds, n: num("n"), seed: num("seed") }
      : study === "report"
        ? { design, element: $<HTMLInputElement>("r-all").checked ? undefined : element, placement, quick: $<HTMLInputElement>("r-quick").checked, seed: num("seed") }
        : { design, element, placement, speeds, n: num("n"), burst, firing, seed: num("seed") };
  (body as { force?: boolean }).force = $<HTMLInputElement>("force").checked;
  $("reused").hidden = true;
  const url = { angles: "/api/launcher/angles", report: "/api/launcher/report", sweep: "/api/launcher/sweep" }[study];
  const btn = $<HTMLButtonElement>("run");
  btn.disabled = true;
  const bar = $("progress");
  bar.hidden = false;
  try {
    const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const j = await r.json();
    if (!r.ok) throw new Error(j.error);
    if (j.reused) {
      $("reused").textContent = "Saved run shown: the same options on the same design and simulator were run before (tick \"run again\" to run it anyway).";
      $("reused").hidden = false;
      await loadRuns(j.file);
      return;
    }
    const t0 = performance.now();
    for (;;) {
      await new Promise((res) => setTimeout(res, 400));
      const s = await getJson<{ state: string; done: number; total: number; file?: string; error?: string }>(`/api/launcher/jobs/${j.job}`);
      if (s.error) throw new Error(s.error);
      const frac = s.total ? s.done / s.total : 0;
      (bar.firstElementChild as HTMLElement).style.width = `${frac * 100}%`;
      const el = (performance.now() - t0) / 1000;
      bar.querySelector("span")!.textContent = s.state === "queued" ? "queued behind another study" : `${s.done} / ${s.total} shots${frac > 0.05 && frac < 1 ? ` · ~${Math.round((el / frac) * (1 - frac))} s left` : ""}`;
      if (s.file) {
        await loadRuns(s.file);
        break;
      }
    }
  } catch (e) {
    showError((e as Error).message);
  } finally {
    btn.disabled = false;
    bar.hidden = true;
  }
}

function studyKind(): "sweep" | "angles" | "report" {
  const v = (document.querySelector('input[name="study"]:checked') as HTMLInputElement).value;
  return v === "angles" || v === "report" ? v : "sweep";
}

function studyChanged(): void {
  const study = studyKind();
  const angles = study === "angles";
  const report = study === "report";
  $("angles-setup").hidden = !angles;
  $("report-setup").hidden = !report;
  $("speeds-setup").hidden = report;
  $("n-row").hidden = report;
  $("firing-row").hidden = report || angles;
  $<HTMLButtonElement>("run").textContent = angles ? "Run angle study" : report ? "Run report" : "Run sweep";
  // an angle study stands at the distance: the start pose does not apply
  if (angles) (document.querySelector('input[name="place"][value="distance"]') as HTMLInputElement).checked = true;
  $<HTMLInputElement>("burst").disabled = angles;
}

const STALE: Record<string, string> = {
  "design changed": "the design (its file, CAD or robot config) changed since",
  "simulator changed": "the launcher simulator changed since",
  "version unknown": "saved before versions were recorded, and the design or simulator changed since",
};

function runLabel(r: LauncherRunEntry): string {
  const p = r.placement as { start?: string; distanceIn?: number };
  const where = p?.start ?? `${p?.distanceIn} in`;
  const s = r.summary as RunSummary;
  const time = new Date(r.created).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
  const old = r.status === "current" ? "" : " · out of date";
  if (r.kind === "report") {
    const rec = (s.elements ?? []).map((e) => `${e.element} ${e.recommended ? `${e.recommended.tps} (${Math.round(e.recommended.rate * 100)} %)` : "none"}`).join(", ");
    return `report · ${where} · ${rec} · ${time}${old}`;
  }
  const best = s.best ? `best ${s.best.tps} (${Math.round(s.best.rate * 100)} %)` : "no hits";
  const what = r.kind === "angles" ? `angles · ${s.bearings} bearings × ${s.speeds}×${s.n}` : `sweep · ${s.speeds}×${s.n}`;
  return `${what} · ${r.elements.join("+")} · ${where} · ${best} · ${time}${old}`;
}

/** This launcher's saved runs; opens `open`, else the ?run= one, else its latest report (a current one first), else its latest run. */
async function loadRuns(open?: string): Promise<void> {
  const design = $<HTMLSelectElement>("design").value;
  runs = await getJson<LauncherRunEntry[]>(`/api/launcher/runs?design=${encodeURIComponent(design)}`);
  const sel = $<HTMLSelectElement>("runs");
  sel.innerHTML = runs.length ? runs.map((r) => `<option value="${esc(r.file)}">${esc(runLabel(r))}</option>`).join("") : `<option value="">none yet</option>`;
  const asked = open ?? new URLSearchParams(location.search).get("run");
  const reports = runs.filter((r) => r.kind === "report");
  const want = (asked && runs.some((r) => r.file === asked) ? asked : null) ?? (reports.find((r) => r.status === "current") ?? reports[0] ?? runs[0])?.file;
  if (want) {
    sel.value = want;
    await openRun(want);
  } else {
    result = null;
    anglesResult = null;
    reportResult = null;
    runStatus(null);
    render();
  }
}

function runStatus(r: LauncherRunEntry | null): void {
  $("run-status").innerHTML = !r
    ? ""
    : r.status === "current"
      ? `<span class="badge current" title="The design and the simulator are unchanged since this run: running the same options again gives the same result">current</span>`
      : `<span class="badge warn" title="Out of date: ${esc(STALE[r.status] ?? r.status)}. Run it again for a current result.">out of date</span>`;
}

async function openRun(file: string): Promise<void> {
  if (!file) return;
  const got = await getJson<SweepResult | AnglesResult | LauncherReport>(`/api/launcher/runs/${encodeURIComponent(file)}`);
  const q = new URLSearchParams(location.search);
  q.set("design", $<HTMLSelectElement>("design").value);
  q.set("run", file);
  history.replaceState(null, "", `?${q}`);
  runStatus(runs.find((r) => r.file === file) ?? null);
  if ("kind" in got && got.kind === "report") {
    reportResult = got;
    anglesResult = null;
    showReportElement(got.elements[0]);
    return;
  }
  reportResult = null;
  if ("kind" in got && got.kind === "angles") {
    anglesResult = got;
    result = null;
    render();
    return;
  }
  anglesResult = null;
  result = got as SweepResult;
  const best = result.best ? result.speeds.findIndex((s) => s.tps === result!.best!.tps) : -1;
  selected = best >= 0 ? best : Math.floor(result.speeds.length / 2);
  render();
}

// ------------------------------------------------------------------ charts

const NS = "http://www.w3.org/2000/svg";
const PAD = { l: 44, r: 14, t: 10, b: 28 };

function xScale(width: number, speeds: SpeedResult[]): (tps: number) => number {
  const lo = speeds[0]!.tps, hi = speeds[speeds.length - 1]!.tps;
  const span = Math.max(1, hi - lo);
  const step = speeds.length > 1 ? span / (speeds.length - 1) : 50;
  const a = lo - step / 2, b = hi + step / 2;
  return (t) => PAD.l + ((t - a) / (b - a)) * (width - PAD.l - PAD.r);
}

function tooltipFor(s: SpeedResult): string {
  const misses = Object.entries(s.outcomes).filter(([k, v]) => k !== "scored" && v).map(([k, v]) => `${k} ${v}`).join(", ") || "none";
  return `<b>${s.tps} ticks/s</b> <span class="k">(${s.wheelRpm.toFixed(0)} rpm, surface ${s.surfaceMs.toFixed(1)} m/s)</span><br>
hit rate <b>${(s.rate * 100).toFixed(0)} %</b> <span class="k">95 % CI ${(s.ci[0] * 100).toFixed(0)}–${(s.ci[1] * 100).toFixed(0)} %, ${s.hits}/${s.n}</span><br>
exit ${s.exitSpeed.mean.toFixed(2)} ± ${s.exitSpeed.sd.toFixed(2)} m/s at ${s.elevationDeg.mean.toFixed(1)}° <span class="k">(${(s.efficiency * 100).toFixed(0)} % of surface)</span><br>
${s.backspinRpm.mean >= 0 ? "backspin" : "topspin"} ${Math.abs(s.backspinRpm.mean).toFixed(0)} rpm · flywheel −${s.wheelDropPct.mean.toFixed(1)} %<br>
<span class="k">misses: ${misses}</span>`;
}

function showTip(html: string, ev: MouseEvent): void {
  const t = $("tooltip");
  t.innerHTML = html;
  t.hidden = false;
  const w = t.offsetWidth, h = t.offsetHeight;
  t.style.left = `${Math.min(window.innerWidth - w - 8, ev.clientX + 14)}px`;
  t.style.top = `${Math.max(8, ev.clientY - h - 10)}px`;
}
const hideTip = () => ($("tooltip").hidden = true);

function svgEl<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number>, parent?: Element): SVGElementTagNameMap[K] {
  const e = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
  parent?.appendChild(e);
  return e;
}

function speedTicks(svg: SVGSVGElement, speeds: SpeedResult[], x: (t: number) => number, h: number): void {
  const every = Math.ceil(speeds.length / 10);
  speeds.forEach((s, i) => {
    if (i % every) return;
    svgEl("text", { x: x(s.tps), y: h - 8, "text-anchor": "middle" }, svg).textContent = String(s.tps);
  });
}

function hitTargets(svg: SVGSVGElement, speeds: SpeedResult[], x: (t: number) => number, h: number): void {
  const w = speeds.length > 1 ? x(speeds[1]!.tps) - x(speeds[0]!.tps) : 40;
  speeds.forEach((s, i) => {
    const r = svgEl("rect", { class: "hit", x: x(s.tps) - w / 2, y: PAD.t, width: w, height: h - PAD.t - PAD.b }, svg);
    r.addEventListener("mousemove", (ev) => showTip(tooltipFor(s), ev));
    r.addEventListener("mouseleave", hideTip);
    r.addEventListener("click", () => {
      selected = i;
      render();
    });
  });
}

function rateChart(r: SweepResult): void {
  const box = $("rate-chart");
  box.innerHTML = "";
  const W = box.clientWidth || 800, H = 280;
  const svg = svgEl("svg", { class: "rate", viewBox: `0 0 ${W} ${H}`, role: "img", "aria-label": "Hit rate against flywheel speed" }, box);
  const sp = r.speeds;
  const x = xScale(W, sp);
  const y = (v: number) => PAD.t + (1 - v) * (H - PAD.t - PAD.b);
  for (const v of [0, 0.25, 0.5, 0.75, 1]) {
    svgEl("line", { class: "grid", x1: PAD.l, x2: W - PAD.r, y1: y(v), y2: y(v) }, svg);
    svgEl("text", { x: PAD.l - 6, y: y(v) + 4, "text-anchor": "end" }, svg).textContent = `${v * 100} %`;
  }
  if (r.best) {
    const step = sp.length > 1 ? (x(sp[1]!.tps) - x(sp[0]!.tps)) / 2 : 10;
    const x0 = x(r.best.band[0]) - step, x1 = x(r.best.band[1]) + step;
    svgEl("rect", { class: "bestband", x: x0, y: PAD.t, width: x1 - x0, height: H - PAD.t - PAD.b }, svg);
  }
  const sel = sp[selected];
  if (sel) svgEl("line", { class: "selband", x1: x(sel.tps), x2: x(sel.tps), y1: PAD.t, y2: H - PAD.b }, svg);
  // 95 % interval band
  const up = sp.map((s) => `${x(s.tps)},${y(s.ci[1])}`);
  const dn = sp.map((s) => `${x(s.tps)},${y(s.ci[0])}`).reverse();
  svgEl("polygon", { class: "ci", points: [...up, ...dn].join(" ") }, svg);
  svgEl("polyline", { class: "line", points: sp.map((s) => `${x(s.tps)},${y(s.rate)}`).join(" ") }, svg);
  sp.forEach((s, i) => svgEl("circle", { class: `dot${i === selected ? " sel" : ""}`, cx: x(s.tps), cy: y(s.rate), r: 4.5 }, svg));
  speedTicks(svg, sp, x, H);
  if (r.best) svgEl("text", { x: x(r.best.tps), y: y(r.best.rate) - 10, "text-anchor": "middle", class: "ref-label" }, svg).textContent = `${(r.best.rate * 100).toFixed(0)} %`;
  hitTargets(svg, sp, x, H);
}

function outcomeChart(r: SweepResult): void {
  const box = $("outcome-chart");
  box.innerHTML = "";
  const W = box.clientWidth || 800, H = 190;
  const svg = svgEl("svg", { class: "outcomes", viewBox: `0 0 ${W} ${H}`, role: "img", "aria-label": "Shot outcomes per speed" }, box);
  const sp = r.speeds;
  const x = xScale(W, sp);
  const y = (v: number) => PAD.t + (1 - v) * (H - PAD.t - PAD.b);
  for (const v of [0, 0.5, 1]) {
    svgEl("line", { class: "grid", x1: PAD.l, x2: W - PAD.r, y1: y(v), y2: y(v) }, svg);
    svgEl("text", { x: PAD.l - 6, y: y(v) + 4, "text-anchor": "end" }, svg).textContent = `${v * 100} %`;
  }
  const bw = Math.max(3, Math.min(28, (sp.length > 1 ? x(sp[1]!.tps) - x(sp[0]!.tps) : 40) - 6));
  for (const s of sp) {
    let acc = 0;
    for (const g of GROUPS) {
      const v = g.of.reduce((a, k) => a + (s.outcomes[k] ?? 0), 0) / Math.max(1, s.n);
      if (v <= 0) continue;
      const y0 = y(acc), y1 = y(acc + v);
      // 2 px surface gap between stacked segments
      svgEl("rect", { x: x(s.tps) - bw / 2, y: y1 + 1, width: bw, height: Math.max(0.5, y0 - y1 - 2), rx: 2, fill: css(g.color) }, svg);
      acc += v;
    }
  }
  speedTicks(svg, sp, x, H);
  hitTargets(svg, sp, x, H);
  $("outcome-legend").innerHTML = GROUPS.map((g) => `<span class="key"><i class="swatch-o" style="background:${css(g.color)}"></i>${g.label}</span>`).join("");
}

// ------------------------------------------------------------------ side and flight views

function setupCanvas(c: HTMLCanvasElement): CanvasRenderingContext2D {
  const dpr = window.devicePixelRatio || 1;
  c.width = Math.round(c.clientWidth * dpr);
  c.height = Math.round(c.clientHeight * dpr);
  const g = c.getContext("2d")!;
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, c.clientWidth, c.clientHeight);
  return g;
}

/** Fits world box (s, z in m) into the canvas, same scale both ways, z up. */
function fit(c: HTMLCanvasElement, s0: number, s1: number, z0: number, z1: number, pad = 18): { sx: (s: number) => number; sz: (z: number) => number; k: number } {
  const W = c.clientWidth, H = c.clientHeight;
  const k = Math.min((W - 2 * pad) / (s1 - s0), (H - 2 * pad) / (z1 - z0));
  const ox = (W - k * (s1 - s0)) / 2, oz = (H - k * (z1 - z0)) / 2;
  return { sx: (s) => ox + (s - s0) * k, sz: (z) => H - oz - (z - z0) * k, k };
}

function pathOf(ex: { path: number[] }): { t: number; x: number; y: number; z: number }[] {
  const p = ex.path;
  const out = [];
  for (let i = 0; i < p.length; i += 4) out.push({ t: p[i]!, x: p[i + 1]!, y: p[i + 2]!, z: p[i + 3]! });
  return out;
}

function sideView(r: SweepResult, s: SpeedResult): void {
  const c = $<HTMLCanvasElement>("side");
  const g = setupCanvas(c);
  if (!info) return;
  const yaw = ((info.mount.yawDeg ?? 0) * Math.PI) / 180;
  const ux = Math.cos(yaw), uy = Math.sin(yaw);
  const proj = (x: number, y: number) => x * ux + y * uy;
  const T = info.tris;
  let s0 = Infinity, s1 = -Infinity, z0 = Infinity, z1 = -Infinity;
  const grow = (sv: number, zv: number, pad = 0) => {
    s0 = Math.min(s0, sv - pad); s1 = Math.max(s1, sv + pad); z0 = Math.min(z0, zv - pad); z1 = Math.max(z1, zv + pad);
  };
  for (let i = 0; i < T.length; i += 3) grow(proj(T[i]!, T[i + 1]!), T[i + 2]!);
  for (const w of info.wheels) for (const cy of w.cylinders) grow(proj(cy.center[0]!, cy.center[1]!), cy.center[2]!, cy.radius);
  const ballR = (r.element === "pollen" ? 2.8 : 3.6) * IN / 2;
  s1 += 0.05; z1 += 0.05;
  const f = fit(c, s0, s1, z0, z1);
  g.fillStyle = "rgba(156,156,156,0.10)";
  g.strokeStyle = "rgba(156,156,156,0.35)";
  g.lineWidth = 1;
  for (let i = 0; i < T.length; i += 9) {
    g.beginPath();
    g.moveTo(f.sx(proj(T[i]!, T[i + 1]!)), f.sz(T[i + 2]!));
    g.lineTo(f.sx(proj(T[i + 3]!, T[i + 4]!)), f.sz(T[i + 5]!));
    g.lineTo(f.sx(proj(T[i + 6]!, T[i + 7]!)), f.sz(T[i + 8]!));
    g.closePath();
    g.fill();
    g.stroke();
  }
  // wheels: circles when the axis is across the view, else their outline from the side
  for (const w of info.wheels)
    for (const cy of w.cylinders) {
      const across = Math.abs(w.axis.x * ux + w.axis.y * uy) < 0.5 && Math.abs(w.axis.z) < 0.5;
      g.strokeStyle = css("--text-secondary");
      g.fillStyle = "rgba(156,156,156,0.18)";
      g.lineWidth = 1.5;
      g.beginPath();
      if (across) g.arc(f.sx(proj(cy.center[0]!, cy.center[1]!)), f.sz(cy.center[2]!), cy.radius * f.k, 0, Math.PI * 2);
      else g.rect(f.sx(proj(cy.center[0]!, cy.center[1]!) - cy.width / 2), f.sz(cy.center[2]! + cy.radius), cy.width * f.k, 2 * cy.radius * f.k);
      g.fill();
      g.stroke();
      g.fillStyle = css("--text-secondary");
      g.font = "11px system-ui";
      g.fillText(cy.material, f.sx(proj(cy.center[0]!, cy.center[1]!)) - 18, f.sz(cy.center[2]!) + 4);
    }
  // ball paths (inside the launcher box) and the ball at a few instants
  for (const ex of s.examples) {
    const pts = pathOf(ex).filter((p) => { const sv = proj(p.x, p.y); return sv >= s0 && sv <= s1 && p.z >= z0 && p.z <= z1; });
    if (!pts.length) continue;
    const col = css(groupOf(ex.outcome).color);
    g.strokeStyle = col;
    g.lineWidth = 2;
    g.beginPath();
    pts.forEach((p, i) => (i ? g.lineTo(f.sx(proj(p.x, p.y)), f.sz(p.z)) : g.moveTo(f.sx(proj(p.x, p.y)), f.sz(p.z))));
    g.stroke();
    g.lineWidth = 1;
    for (let i = 0; i < pts.length; i += Math.max(1, Math.floor(pts.length / 6))) {
      const p = pts[i]!;
      g.beginPath();
      g.arc(f.sx(proj(p.x, p.y)), f.sz(p.z), ballR * f.k, 0, Math.PI * 2);
      g.stroke();
    }
  }
  scaleBar(g, c, f.k);
}

function scaleBar(g: CanvasRenderingContext2D, c: HTMLCanvasElement, k: number): void {
  const choices = [0.01, 0.02, 0.05, 0.1, 0.25, 0.5, 1];
  const len = choices.find((v) => v * k > 50) ?? 1;
  const x = 10, y = c.clientHeight - 10;
  g.strokeStyle = css("--text-secondary");
  g.fillStyle = css("--text-secondary");
  g.lineWidth = 1.5;
  g.beginPath();
  g.moveTo(x, y);
  g.lineTo(x + len * k, y);
  g.stroke();
  g.font = "11px system-ui";
  g.fillText(len >= 0.1 ? `${(len / IN).toFixed(0)} in` : `${len * 1000} mm`, x + len * k + 6, y + 4);
}

function flightView(r: SweepResult, s: SpeedResult): void {
  const c = $<HTMLCanvasElement>("flight");
  const g = setupCanvas(c);
  // the vertical plane through the robot along the line to the opening centre
  const O = r.scene.opening;
  let ox = 0, oy = 0;
  for (let i = 0; i < O.length; i += 3) (ox += O[i]!), (oy += O[i + 1]!);
  ox /= O.length / 3; oy /= O.length / 3;
  const L = Math.hypot(ox, oy);
  const ux = ox / L, uy = oy / L;
  const proj = (x: number, y: number) => x * ux + y * uy;
  const paths = s.examples.map(pathOf);
  let s1 = L + 0.5, z1 = 2.0;
  for (const p of paths) for (const q of p) (s1 = Math.max(s1, proj(q.x, q.y))), (z1 = Math.max(z1, q.z));
  const rl = (r.scene.robot.lengthIn * IN) / 2;
  const f = fit(c, -rl - 0.1, Math.min(s1 + 0.1, L + 2.5), -0.05, z1 + 0.1);
  // floor and robot
  g.strokeStyle = css("--border");
  g.lineWidth = 1;
  g.beginPath();
  g.moveTo(0, f.sz(0));
  g.lineTo(c.clientWidth, f.sz(0));
  g.stroke();
  g.fillStyle = "rgba(156,156,156,0.15)";
  g.fillRect(f.sx(-rl), f.sz(r.scene.robot.heightIn * IN), 2 * rl * f.k, r.scene.robot.heightIn * IN * f.k);
  // CELLs
  for (const cell of r.scene.cells) {
    const T = cell.tris;
    g.fillStyle = cell.target ? "rgba(239,239,239,0.10)" : "rgba(156,156,156,0.06)";
    g.strokeStyle = cell.target ? "rgba(239,239,239,0.35)" : "rgba(156,156,156,0.25)";
    for (let i = 0; i < T.length; i += 9) {
      g.beginPath();
      g.moveTo(f.sx(proj(T[i]!, T[i + 1]!)), f.sz(T[i + 2]!));
      g.lineTo(f.sx(proj(T[i + 3]!, T[i + 4]!)), f.sz(T[i + 5]!));
      g.lineTo(f.sx(proj(T[i + 6]!, T[i + 7]!)), f.sz(T[i + 8]!));
      g.closePath();
      g.fill();
      g.stroke();
    }
  }
  // the opening
  g.strokeStyle = css("--text-primary");
  g.lineWidth = 2;
  g.beginPath();
  for (let i = 0; i <= O.length; i += 3) {
    const j = i % O.length;
    const X = f.sx(proj(O[j]!, O[j + 1]!)), Z = f.sz(O[j + 2]!);
    i ? g.lineTo(X, Z) : g.moveTo(X, Z);
  }
  g.stroke();
  g.fillStyle = css("--text-secondary");
  g.font = "11px system-ui";
  g.fillText("CELL opening", f.sx(proj(O[6]!, O[7]!)) + 6, f.sz(O[8]!) - 4);
  // trajectories
  s.examples.forEach((ex, k) => {
    const pts = paths[k]!;
    g.strokeStyle = css(groupOf(ex.outcome).color);
    g.lineWidth = 2;
    g.beginPath();
    pts.forEach((p, i) => (i ? g.lineTo(f.sx(proj(p.x, p.y)), f.sz(p.z)) : g.moveTo(f.sx(proj(p.x, p.y)), f.sz(p.z))));
    g.stroke();
  });
  scaleBar(g, c, f.k);
  const legend = s.examples.map((ex) => groupOf(ex.outcome).label);
  g.fillStyle = css("--text-secondary");
  g.fillText(legend.length ? `${legend.length} example shots: ${[...new Set(legend)].join(", ")}` : "no example shots recorded", 10, 14);
}

// ------------------------------------------------------------------ table and profile

function table(r: SweepResult): void {
  const flexed = r.speeds.some((s) => s.frameMm);
  const head = ["ticks/s", "wheel rpm", "surface m/s", "hit rate", "95 % CI", "exit m/s", "angle °", "yaw °", "spin rpm (+back)", "exit height in", "% of surface", "flywheel drop", "squeeze N", ...(flexed ? ["frame gave mm", "frame twist °"] : []), "in launcher ms", ...MISSES];
  const rows = r.speeds.map((s, i) => {
    const cells = [
      s.tps, s.wheelRpm.toFixed(0), s.surfaceMs.toFixed(2), `${(s.rate * 100).toFixed(0)} %`, `${(s.ci[0] * 100).toFixed(0)}–${(s.ci[1] * 100).toFixed(0)} %`,
      `${s.exitSpeed.mean.toFixed(2)} ± ${s.exitSpeed.sd.toFixed(2)}`, `${s.elevationDeg.mean.toFixed(1)} ± ${s.elevationDeg.sd.toFixed(2)}`, s.yawDeg.mean.toFixed(1), s.backspinRpm.mean.toFixed(0), s.exitHeightIn.mean.toFixed(1),
      `${(s.efficiency * 100).toFixed(1)} %`, `${s.wheelDropPct.mean.toFixed(1)} %`, s.peakSqueezeN.mean.toFixed(0), ...(flexed ? [s.frameMm?.mean.toFixed(1) ?? "", s.frameDeg?.mean.toFixed(2) ?? ""] : []), s.timeInLauncherMs.mean.toFixed(0),
      ...MISSES.map((k) => s.outcomes[k] ?? 0),
    ];
    return `<tr data-i="${i}" class="${i === selected ? "sel" : ""}">${cells.map((c) => `<td>${c}</td>`).join("")}</tr>`;
  });
  $("table").innerHTML = `<thead><tr>${head.map((h) => `<th>${h}</th>`).join("")}</tr></thead><tbody>${rows.join("")}</tbody>`;
  $("table").querySelectorAll("tbody tr").forEach((tr) =>
    tr.addEventListener("click", () => {
      selected = Number((tr as HTMLElement).dataset.i);
      render();
    }),
  );
}

/** Shows an element of a report: its speeds (coarse and fine together) in the sweep charts below the summary. */
function showReportElement(e: ElementReport | undefined): void {
  reportShown = e ?? null;
  if (e) {
    const rec = e.recommended;
    result = { ...e.fine, speeds: e.speeds, n: e.fine.n, best: rec ? { tps: rec.tps, rate: rec.rate, band: rec.band } : null } as SweepResult;
    const i = rec ? e.speeds.findIndex((s) => s.tps === rec.tps) : -1;
    selected = i >= 0 ? i : Math.floor(e.speeds.length / 2);
  } else result = null;
  render();
}

const pct = (x: number) => `${Math.round(x * 100)} %`;

function renderReport(r: LauncherReport): void {
  const where = "start" in r.placement ? r.placement.start : `${r.placement.distanceIn} in from the ${r.placement.alliance} CELL`;
  $("report-info").textContent = `${r.design} · from ${where} · fired ${r.firing === "gate" ? `as the code does, ${r.burst} balls back to back` : `from a steady flywheel, bursts of ${r.burst}`} · seed ${r.seed} · ${r.elapsedS} s`;
  const cards = r.elements.map((e, idx) => {
    const g = e.gap;
    const rec = e.recommended;
    const s = e.atRecommended;
    const gap = g.minGapMm !== null ? `gap ${g.minGapMm.toFixed(1)} mm for a ${g.ballDiaMm.toFixed(1)} mm ball: squeeze <b>${g.squeezeMm!.toFixed(1)} mm</b>${g.rollerSqueezeMm !== null ? ` (${g.rollerSqueezeMm.toFixed(1)} mm at the rollers)` : ""}` : "nothing faces the wheel";
    if (!rec || !s) return `<div class="rcard"><h3>${e.element.toUpperCase()}</h3><p>${gap}</p><p class="warn">No speed scored: check the feed and the geometry (Speed sweep, example shots).</p></div>`;
    const misses = Object.entries(s.outcomes).filter(([k, v]) => k !== "scored" && v > 0).map(([k, v]) => `${esc(k)} ${v}`).join(", ") || "none";
    const byBall = s.byBallInBurst ? `<tr><th>ball by ball</th><td>hit ${s.byBallInBurst.map(pct).join(" / ")} · flywheel ${s.byBallInBurstTps!.map((x) => x.toFixed(0)).join(" / ")} ticks/s as each arrives</td></tr>` : "";
    const sens = e.sensitivity.length
      ? `<table class="sens"><thead><tr><th class="l">if the estimates are off</th><th>hit rate at ${rec.tps}</th><th>change</th></tr></thead><tbody>${e.sensitivity
          .map((k) => `<tr title="${esc(k.change)}"><td class="l">${esc(k.label)}</td><td>${pct(k.rate)}</td><td class="${k.deltaPts <= -15 ? "neg" : k.deltaPts >= 15 ? "pos" : ""}">${k.label === "as designed" ? "" : `${k.deltaPts >= 0 ? "+" : ""}${k.deltaPts.toFixed(0)} pts`}</td></tr>`)
          .join("")}</tbody></table>`
      : "";
    const at = e.atTarget ? `<tr><th>at the code's ${r.targetTps}</th><td>${pct(e.atTarget.rate)}${e.atTarget.tps !== r.targetTps ? ` (nearest tried ${e.atTarget.tps})` : ""}</td></tr>` : "";
    return `<div class="rcard${reportShown === e ? " sel" : ""}">
      <h3>${e.element.toUpperCase()}: run at <b>${rec.tps} ticks/s</b> · ${pct(rec.rate)} <span class="hint">(95 % ${pct(rec.ci[0])}–${pct(rec.ci[1])})</span></h3>
      <table class="kv"><tbody>
        <tr><th>squeeze</th><td>${gap}</td></tr>
        <tr><th>plateau</th><td>within 10 points from ${rec.band[0]} to ${rec.band[1]} ticks/s · ${pct(rec.robustRate)} averaged over ±30</td></tr>
        ${at}
        <tr><th>the shot</th><td>exit ${s.exitSpeed.mean.toFixed(2)} m/s at ${s.elevationDeg.mean.toFixed(1)}°, backspin ${s.backspinRpm.mean.toFixed(0)} rpm (${s.arrivalBackspinRpm.mean.toFixed(0)} at the CELL)</td></tr>
        <tr><th>misses</th><td>${misses} · ${pct(s.bounceOutShare)} of the balls that went in bounced back out</td></tr>
        ${byBall}
        <tr><th>flywheel</th><td>dips ${s.wheelDropPct.mean.toFixed(1)} % per ball${s.gateOpenS !== undefined ? ` · gate opens ${s.gateOpenS.toFixed(2)} s after the command` : ""}</td></tr>
      </tbody></table>
      ${sens}
      <button type="button" class="show" data-i="${idx}">Show the speed sweep below</button>
    </div>`;
  });
  $("report-body").innerHTML = cards.join("") + r.warnings.map((w) => `<p class="warn">⚠ ${esc(w)}</p>`).join("");
  $("report-body").querySelectorAll("button.show").forEach((b) => b.addEventListener("click", () => showReportElement(r.elements[Number((b as HTMLElement).dataset.i)])));
}

function render(): void {
  const r = result;
  $("empty").hidden = !!r || !!anglesResult || !!reportResult;
  $("result").hidden = !r;
  $("angles").hidden = !anglesResult;
  $("report").hidden = !reportResult;
  if (reportResult) renderReport(reportResult);
  if (anglesResult) renderAngles(anglesResult);
  if (!r) return;
  const where = "start" in r.placement ? r.placement.start : `${r.placement.distanceIn} in from the ${r.placement.alliance} CELL`;
  $("result-info").textContent = `${r.design} · ${r.element} · from ${where} · ${r.n} shots per speed${r.burst > 1 ? ` in bursts of ${r.burst}` : ""} · seed ${r.seed} · ${r.elapsedS} s`;
  $("best").innerHTML = r.best
    ? `Best: <b>${r.best.tps} ticks/s</b> (${(r.best.rate * 100).toFixed(0)} %). Within 5 points of it: ${r.best.band[0]}–${r.best.band[1]} ticks/s. The shaded band is that range; the light band around the line is the 95 % interval.`
    : "No speed scored. Try other speeds or another position.";
  rateChart(r);
  outcomeChart(r);
  const s = r.speeds[selected] ?? r.speeds[0]!;
  $("sel-speed").textContent = `${s.tps} ticks/s (${(s.rate * 100).toFixed(0)} %)`;
  sideView(r, s);
  flightView(r, s);
  table(r);
  const p = r.profile;
  $("profile").textContent = p
    ? `exitEfficiency: ${p.exitEfficiency}\nhoodAngleDeg: ${p.hoodAngleDeg}\nspread: { speedPct: ${p.spread.speedPct}, angleDeg: ${p.spread.angleDeg} }\nspeedDropPerShot: ${p.speedDropPerShot}` +
      (p.spin ? `\nspin: { backspinRatio: ${p.spin.backspinRatio}, sidespinRatio: ${p.spin.sidespinRatio}, spreadPct: ${p.spin.spreadPct} }` : "")
    : "–";
}

// ------------------------------------------------------------------ angle study

const AIMS: { key: "robot" | "turret"; label: string; cls: string }[] = [
  { key: "robot", label: "turning the robot", cls: "s-robot" },
  { key: "turret", label: "turning the turret", cls: "s-turret" },
];

function angleTip(row: AngleRow): string {
  const head = `<b>bearing ${row.bearingDeg}°, ${row.turnWith === "robot" ? "robot turns" : "turret turns"}</b>`;
  if (!row.ok) return `${head}<br><span class="k">${esc(row.error ?? "cannot aim")}</span>`;
  const f = (v: number | undefined, d = 0) => (v === undefined || !Number.isFinite(v) ? "–" : v.toFixed(d));
  const misses = row.outcomes ? Object.entries(row.outcomes).filter(([k, v]) => k !== "scored" && v).map(([k, v]) => `${k} ${v}`).join(", ") || "none" : "–";
  return `${head}<br>
best ${row.best ? `<b>${(row.best.rate * 100).toFixed(0)} %</b> at ${row.best.tps} ticks/s <span class="k">(95 % CI ${(row.best.ci[0] * 100).toFixed(0)}–${(row.best.ci[1] * 100).toFixed(0)} %)</span>` : "<b>0 %</b>"}<br>
robot heading ${row.headingDeg.toFixed(1)}°${row.turnWith === "turret" ? `, turret ${row.turretDeg.toFixed(1)}°` : ""}<br>
leaves with backspin ${f(row.exit?.backspinRpm.mean)} · sidespin ${f(row.exit?.sidespinRpm.mean)} · rifle ${f(row.exit?.rifleRpm.mean)} rpm<br>
at the CELL: ${f(row.arrival?.speed.mean, 2)} m/s, ${f(row.arrival?.yawDeg.mean, 1)}° off straight, backspin ${f(row.arrival?.backspinRpm.mean)} · sidespin ${f(row.arrival?.sidespinRpm.mean)} · along the CELL ${f(row.arrival?.inAxisRpm.mean)} rpm<br>
<span class="k">misses: ${misses}</span>`;
}

/** A line chart against bearing, one series per aim; null values leave a gap. */
function bearingChart(box: HTMLElement, r: AnglesResult, value: (row: AngleRow) => number | null, fmt: (v: number) => string, fixed?: [number, number], label?: string): void {
  box.innerHTML = "";
  const W = box.clientWidth || 800, H = 260;
  const svg = svgEl("svg", { class: "angles", viewBox: `0 0 ${W} ${H}`, role: "img", "aria-label": label ?? "Against bearing" }, box);
  const bearings = [...new Set(r.rows.map((x) => x.bearingDeg))].sort((a, b) => a - b);
  const vals = r.rows.map(value).filter((v): v is number => v !== null && Number.isFinite(v));
  let [lo, hi] = fixed ?? [Math.min(0, ...vals), Math.max(0, ...vals)];
  if (hi - lo < 1e-9) hi = lo + 1;
  // round ticks: 1, 2 or 5 × 10^k, four or five intervals
  let tick = (hi - lo) / 4;
  if (!fixed) {
    const p10 = 10 ** Math.floor(Math.log10(tick));
    tick = [1, 2, 5, 10].map((m) => m * p10).find((m) => m >= tick)!;
    lo = Math.floor(lo / tick) * tick;
    hi = Math.ceil(hi / tick) * tick;
  }
  const b0 = bearings[0]!, b1 = bearings[bearings.length - 1]!;
  const span = Math.max(1, b1 - b0);
  const step = bearings.length > 1 ? span / (bearings.length - 1) : 10;
  const R = 140; // room for end labels
  const x = (b: number) => PAD.l + ((b - (b0 - step / 2)) / (span + step)) * (W - PAD.l - R);
  const y = (v: number) => PAD.t + (1 - (v - lo) / (hi - lo)) * (H - PAD.t - PAD.b);
  for (let v = lo; v <= hi + tick * 1e-6; v += tick) {
    svgEl("line", { class: "grid", x1: PAD.l, x2: W - R, y1: y(v), y2: y(v) }, svg);
    svgEl("text", { x: PAD.l - 6, y: y(v) + 4, "text-anchor": "end" }, svg).textContent = fmt(v);
  }
  if (lo < 0 && hi > 0) svgEl("line", { class: "zero", x1: PAD.l, x2: W - R, y1: y(0), y2: y(0) }, svg);
  for (const b of bearings) svgEl("text", { x: x(b), y: H - 8, "text-anchor": "middle" }, svg).textContent = `${b}°`;
  const ends: { y: number; text: string }[] = [];
  for (const aim of AIMS) {
    const rows = bearings.map((b) => r.rows.find((x) => x.bearingDeg === b && x.turnWith === aim.key)).filter((x): x is AngleRow => !!x);
    if (!rows.length) continue;
    // polyline segments between reachable points
    let seg: string[] = [];
    const flush = () => {
      if (seg.length > 1) svgEl("polyline", { class: aim.cls, points: seg.join(" ") }, svg);
      seg = [];
    };
    for (const row of rows) {
      const v = value(row);
      if (v === null || !Number.isFinite(v)) flush();
      else seg.push(`${x(row.bearingDeg)},${y(v)}`);
    }
    flush();
    let last: { b: number; v: number } | null = null;
    for (const row of rows) {
      const v = value(row);
      if (v === null || !Number.isFinite(v)) continue;
      svgEl("circle", { class: aim.cls, cx: x(row.bearingDeg), cy: y(v), r: 4.5 }, svg);
      last = { b: row.bearingDeg, v };
    }
    if (last) ends.push({ y: y(last.v), text: aim.label });
  }
  // direct labels at the right end, pushed apart
  ends.sort((a, b) => a.y - b.y);
  for (let i = 1; i < ends.length; i++) if (ends[i]!.y - ends[i - 1]!.y < 14) ends[i]!.y = ends[i - 1]!.y + 14;
  for (const e of ends) svgEl("text", { class: "end-label", x: W - R + 8, y: e.y + 4 }, svg).textContent = e.text;
  // hover: one target per bearing column, showing both aims
  const w = bearings.length > 1 ? x(bearings[1]!) - x(bearings[0]!) : 60;
  for (const b of bearings) {
    const rect = svgEl("rect", { class: "hit", x: x(b) - w / 2, y: PAD.t, width: w, height: H - PAD.t - PAD.b }, svg);
    const rows = r.rows.filter((x) => x.bearingDeg === b);
    rect.addEventListener("mousemove", (ev) => showTip(rows.map(angleTip).join("<hr>"), ev));
    rect.addEventListener("mouseleave", hideTip);
  }
}

function renderAngles(r: AnglesResult): void {
  $("angles-info").textContent = `${r.design} · ${r.element} · ${r.distanceIn} in from the ${r.alliance} CELL · speeds ${r.speeds[0]}–${r.speeds[r.speeds.length - 1]} ticks/s × ${r.n} shots · seed ${r.seed} · ${r.elapsedS} s`;
  const present = AIMS.filter((a) => r.rows.some((x) => x.turnWith === a.key));
  $("angles-legend").innerHTML = present.map((a) => `<span class="key"><i class="swatch-l ${a.cls}" style="border-color:${css(a.key === "robot" ? "--series-1" : "--series-2")}"></i>aim by ${a.label}</span>`).join("");
  bearingChart($("angles-rate"), r, (row) => (row.ok ? (row.best?.rate ?? 0) : null), (v) => `${Math.round(v * 100)} %`, [0, 1], "Best hit rate against bearing");
  bearingChart($("angles-spin"), r, (row) => (row.ok && row.arrival && Number.isFinite(row.arrival.backspinRpm.mean) ? row.arrival.backspinRpm.mean : null), (v) => v.toFixed(0), undefined, "Backspin at the CELL against bearing");
  const diffs = r.difference.filter((d) => d.points !== null);
  const blocked = r.rows.filter((x) => !x.ok);
  $("angles-diff").innerHTML =
    (diffs.length ? `Turret minus robot, at each one's best speed: ${diffs.map((d) => `${d.bearingDeg}°: <b>${d.points! >= 0 ? "+" : ""}${d.points}</b> points`).join(" · ")}.` : "") +
    (blocked.length ? ` Cannot aim: ${blocked.map((x) => `${x.bearingDeg}° by ${x.turnWith}`).join(", ")}.` : "");
  const f = (v: number | undefined, d = 0) => (v === undefined || !Number.isFinite(v) ? "–" : v.toFixed(d));
  const rows = [...r.rows].sort((a, b) => a.bearingDeg - b.bearingDeg || a.turnWith.localeCompare(b.turnWith));
  $("angles-table").innerHTML =
    `<thead><tr><th>bearing</th><th class="l">aim</th><th>heading</th><th>turret</th><th>best ticks/s</th><th>rate</th><th>95 % CI</th><th>exit back / side / rifle rpm</th><th>at CELL m/s</th><th title="spin in the CELL's axes: about its cross axis (+ = backspin), the vertical, and its horizontal in-axis">CELL back / side / in rpm</th><th>yaw at CELL</th></tr></thead><tbody>` +
    rows
      .map((x) =>
        x.ok
          ? `<tr><td>${x.bearingDeg}°</td><td class="l">${x.turnWith}</td><td>${x.headingDeg.toFixed(1)}°</td><td>${x.turnWith === "turret" ? `${x.turretDeg.toFixed(1)}°` : "–"}</td><td>${x.best?.tps ?? "–"}</td><td>${x.best ? (x.best.rate * 100).toFixed(0) : 0} %</td><td>${x.best ? `${(x.best.ci[0] * 100).toFixed(0)}–${(x.best.ci[1] * 100).toFixed(0)} %` : "–"}</td><td>${f(x.exit?.backspinRpm.mean)} / ${f(x.exit?.sidespinRpm.mean)} / ${f(x.exit?.rifleRpm.mean)}</td><td>${f(x.arrival?.speed.mean, 2)}</td><td>${f(x.arrival?.backspinRpm.mean)} / ${f(x.arrival?.sidespinRpm.mean)} / ${f(x.arrival?.inAxisRpm?.mean)}</td><td>${f(x.arrival?.yawDeg.mean, 1)}°</td></tr>`
          : `<tr><td>${x.bearingDeg}°</td><td class="l">${x.turnWith}</td><td colspan="9" class="l">cannot aim: ${esc(x.error ?? "")}</td></tr>`,
      )
      .join("") +
    "</tbody>";
}

// ------------------------------------------------------------------ start

async function main(): Promise<void> {
  designs = await getJson("/api/launcher/designs");
  $<HTMLSelectElement>("design").innerHTML = designs.map((d) => `<option value="${esc(d.name)}">${esc(d.name)}${d.error ? " (error)" : ""}</option>`).join("");
  const starts = await getJson<{ name: string; description: string }[]>("/api/launcher/starts");
  $<HTMLSelectElement>("start").innerHTML = starts.map((s) => `<option value="${esc(s.name)}" title="${esc(s.description)}">${esc(s.name)}</option>`).join("");
  $<HTMLSelectElement>("start").value = "red-hive";
  const asked = new URLSearchParams(location.search).get("design");
  const name = designs.some((d) => d.name === asked) ? asked! : designs[0]?.name;
  if (!name) {
    showError("No launcher designs in configs/launchers.");
    return;
  }
  $<HTMLSelectElement>("design").value = name;
  $("crumb-design").textContent = name;
  document.title = `BIOBUZZ sim: ${name}`;
  // another launcher is another page (its own saved runs)
  $("design").addEventListener("change", () => (location.href = `/launcher/design?design=${encodeURIComponent($<HTMLSelectElement>("design").value)}`));
  for (const id of ["from", "to"]) $(id).addEventListener("input", speedHint);
  $("setup").addEventListener("submit", runSweep);
  for (const el of document.querySelectorAll('input[name="study"]')) el.addEventListener("change", studyChanged);
  $("runs").addEventListener("change", () => openRun($<HTMLSelectElement>("runs").value));
  window.addEventListener("resize", render);
  studyChanged();
  await loadDesign(name);
  await loadRuns();
}

void main();
