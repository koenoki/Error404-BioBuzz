/**
 * 2D replay viewer: top-down field, robot, elements, shots, HIVE state, telemetry, events,
 * and channel charts, all driven by one match-time cursor. Renders the replay format in
 * src/replay/format.ts (a 3D viewer can render the same files).
 */
import type { Replay, Track } from "../src/replay/format.ts";
import { FIELD, FLOWER, HIVE, ZONES, APRILTAG, flowerAxis, m, type Alliance, type CellSide } from "../src/field/spec.ts";
import { cellBox, cellFrame, hivePivot } from "../src/field/hive.ts";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const css = (v: string) => getComputedStyle(document.documentElement).getPropertyValue(v).trim();

let replay: Replay | null = null;
let now = 0;
let playing = false;
let speed = 1;
let tMin = -1;
let tMax = 38;

// ------------------------------------------------------------------ loading

interface Listing {
  name: string;
  meta: Replay["meta"];
  result: any;
}

async function refreshList(select?: string): Promise<void> {
  const sel = $<HTMLSelectElement>("replay-select");
  let list: Listing[] = [];
  try {
    list = await (await fetch("/api/replays")).json();
  } catch {
    /* opened without the server */
  }
  sel.innerHTML = "";
  if (!list.length) sel.append(new Option("(no replays in runs/: run `bun sim run <OpMode>`)", ""));
  for (const r of list) {
    const pts = r.result?.autoPoints ?? "?";
    sel.append(new Option(`${r.meta.opmode} · ${String(r.meta.scenario && (r.meta.scenario as any).id)} · ${pts} pts · ${new Date(r.meta.createdAt).toLocaleString()}`, r.name));
  }
  const want = select ?? new URLSearchParams(location.search).get("replay") ?? list[0]?.name;
  if (want) {
    sel.value = want;
    await loadByName(want);
  }
}

async function loadByName(name: string): Promise<void> {
  if (!name) return;
  const r = (await (await fetch(`/api/replays/${encodeURIComponent(name)}`)).json()) as Replay;
  const q = new URLSearchParams(location.search);
  q.set("replay", name);
  history.replaceState(null, "", `?${q}`);
  setReplay(r);
}

async function loadFile(f: File): Promise<void> {
  let text: string;
  if (f.name.endsWith(".gz")) {
    const ds = f.stream().pipeThrough(new DecompressionStream("gzip"));
    text = await new Response(ds).text();
  } else text = await f.text();
  setReplay(JSON.parse(text));
}

function setReplay(r: Replay): void {
  replay = r;
  tMin = Math.min(-0.5, ...r.tracks.robot!.t.slice(0, 1));
  tMax = r.meta.durationS;
  now = 0;
  const sc = r.meta.scenario as any;
  $("meta").textContent = `${r.meta.javaClass} · robot ${r.meta.robot} · start ${sc?.start?.alliance ?? ""} ${sc?.id ?? ""} · seed ${r.meta.seed}`;
  const slider = $<HTMLInputElement>("slider");
  slider.min = String(tMin);
  slider.max = String(tMax);
  renderResult();
  renderEvents();
  renderMarkers();
  computeView(r);
  const ghostLabel = $("ghost-label");
  ghostLabel.textContent = r.ghost ? (r.overlay ? `simulated, as measured (${r.ghost.source.replace(/^simulated /, "")})` : `odometry ghost (${r.ghost.source})`) : "odometry ghost";
  $("overlay-toggle").hidden = !r.overlay;
  $("score").hidden = r.meta.environment === "open";
  $("toggle-paths").hidden = r.shots.length === 0;
  $("toggle-camera").hidden = r.camera.length === 0;
  $("camera-panel").hidden = r.camera.length === 0;
  const faithful = r.camera.some((c) => c.image);
  $("camera-mode").textContent = r.camera.length ? (faithful ? "(rendered frames, faithful mode)" : "(detections, fast mode)") : "";
  cameraImages.clear();
  $("overlay-label").textContent = r.overlay ? `real robot (${r.overlay.source})` : "";
  setupCharts();
  const t0 = Number(new URLSearchParams(location.search).get("t"));
  if (Number.isFinite(t0) && t0 !== 0) now = Math.max(tMin, Math.min(tMax, t0));
  draw();
}

// ------------------------------------------------------------------ sampling

function idx(ts: number[], t: number): number {
  // last index with ts[i] <= t
  let lo = 0;
  let hi = ts.length - 1;
  if (hi < 0 || t < ts[0]!) return -1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (ts[mid]! <= t) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/** Interpolated pose (m, yaw rad) from a track, or null when hidden / not yet present. */
function poseAt(tr: Track, t: number): { x: number; y: number; z: number; yaw: number } | null {
  if (tr.hidden?.some(([a, b]) => t >= a && t < b)) return null;
  const i = idx(tr.t, t);
  if (i < 0) return null;
  const j = Math.min(i + 1, tr.t.length - 1);
  const t0 = tr.t[i]!;
  const t1 = tr.t[j]!;
  // a gap longer than a hide interval means the object was elsewhere: don't interpolate across it
  const a = j > i && t1 - t0 < 0.5 ? (t - t0) / (t1 - t0) : 0;
  const p = (k: number) => tr.p[i * 7 + k]! + ((tr.p[j * 7 + k] ?? tr.p[i * 7 + k]!) - tr.p[i * 7 + k]!) * Math.max(0, Math.min(1, a));
  const qw = tr.p[i * 7 + 3]! / 1e4;
  const qz = tr.p[i * 7 + 6]! / 1e4;
  return { x: p(0) / 1000, y: p(1) / 1000, z: p(2) / 1000, yaw: 2 * Math.atan2(qz, qw) };
}

function seriesAt(ts: number[], vs: number[], t: number): number | null {
  const i = idx(ts, t);
  return i < 0 ? null : vs[i]!;
}

// ------------------------------------------------------------------ field drawing

const fieldCanvas = $<HTMLCanvasElement>("field");
const ctx = fieldCanvas.getContext("2d")!;
let ppm = 100; // pixels per metre
let ox = 0;
let oy = 0;
/** Area shown (m): the field for matches, the area the robot used for open-floor runs. */
let view = { cx: 0, cy: 0, size: m(FIELD.sizeIn) };
const isOpen = () => replay?.meta.environment === "open";

function computeView(r: Replay): void {
  if (r.meta.environment !== "open") {
    view = { cx: 0, cy: 0, size: m(FIELD.sizeIn) };
    return;
  }
  let x0 = Infinity;
  let x1 = -Infinity;
  let y0 = Infinity;
  let y1 = -Infinity;
  const add = (x: number, y: number) => {
    x0 = Math.min(x0, x);
    x1 = Math.max(x1, x);
    y0 = Math.min(y0, y);
    y1 = Math.max(y1, y);
  };
  const rt = r.tracks.robot!;
  for (let i = 0; i < rt.t.length; i++) add(rt.p[i * 7]! / 1000, rt.p[i * 7 + 1]! / 1000);
  for (const p of [r.overlay, r.ghost]) if (p) p.x.forEach((x, i) => add(x, p.y[i]!));
  const pad = 0.5;
  view = { cx: (x0 + x1) / 2, cy: (y0 + y1) / 2, size: Math.max(2.5, x1 - x0 + 2 * pad, y1 - y0 + 2 * pad) };
}

function fit(): void {
  const r = fieldCanvas.getBoundingClientRect();
  const dpr = window.devicePixelRatio || 1;
  fieldCanvas.width = Math.round(r.width * dpr);
  fieldCanvas.height = Math.round(r.height * dpr);
  const size = Math.min(fieldCanvas.width, fieldCanvas.height) - 40 * dpr;
  ppm = size / view.size;
  ox = fieldCanvas.width / 2 - view.cx * ppm;
  oy = fieldCanvas.height / 2 - 8 * dpr + view.cy * ppm;
}

/** Open floor: foam tiles around the area used, no field elements. */
function drawOpenFloor(): void {
  const tile = m(FIELD.tileIn);
  const half = view.size / 2;
  const x0 = Math.floor((view.cx - half) / tile) * tile;
  const y0 = Math.floor((view.cy - half) / tile) * tile;
  ctx.fillStyle = "#2a2c30";
  ctx.fillRect(X(view.cx - half), Y(view.cy + half), view.size * ppm, view.size * ppm);
  ctx.save();
  ctx.beginPath();
  ctx.rect(X(view.cx - half), Y(view.cy + half), view.size * ppm, view.size * ppm);
  ctx.clip();
  ctx.strokeStyle = "#3a3d42";
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let x = x0; x <= view.cx + half; x += tile) {
    ctx.moveTo(X(x), Y(view.cy - half));
    ctx.lineTo(X(x), Y(view.cy + half));
  }
  for (let y = y0; y <= view.cy + half; y += tile) {
    ctx.moveTo(X(view.cx - half), Y(y));
    ctx.lineTo(X(view.cx + half), Y(y));
  }
  ctx.stroke();
  ctx.restore();
  ctx.fillStyle = css("--text-secondary");
  ctx.font = `${Math.round(11 * (window.devicePixelRatio || 1))}px system-ui`;
  ctx.textAlign = "left";
  ctx.fillText("open floor (24 in tiles)", X(view.cx - half) + 6, Y(view.cy - half) - 6);
}

/** A path as a polyline up to time t (solid) with the rest faint. */
function drawPath(p: { t: number[]; x: number[]; y: number[] }, t: number, color: string, dash: number[]): void {
  const end = idx(p.t, t);
  ctx.strokeStyle = color;
  ctx.lineWidth = 2;
  ctx.setLineDash(dash);
  ctx.globalAlpha = 0.25;
  ctx.beginPath();
  p.x.forEach((x, i) => (i ? ctx.lineTo(X(x), Y(p.y[i]!)) : ctx.moveTo(X(x), Y(p.y[i]!))));
  ctx.stroke();
  ctx.globalAlpha = 1;
  if (end > 0) {
    ctx.beginPath();
    for (let i = 0; i <= end; i++) i ? ctx.lineTo(X(p.x[i]!), Y(p.y[i]!)) : ctx.moveTo(X(p.x[i]!), Y(p.y[i]!));
    ctx.stroke();
  }
  ctx.setLineDash([]);
}

/** Field metres -> canvas pixels (+Y up, audience at the bottom). */
const X = (x: number) => ox + x * ppm;
const Y = (y: number) => oy - y * ppm;

function poly(pts: { x: number; y: number }[]): void {
  ctx.beginPath();
  pts.forEach((p, i) => (i ? ctx.lineTo(X(p.x), Y(p.y)) : ctx.moveTo(X(p.x), Y(p.y))));
  ctx.closePath();
}

function drawStaticField(): void {
  const half = m(FIELD.halfIn);
  const tile = m(FIELD.tileIn);
  ctx.fillStyle = "#2a2c30";
  ctx.fillRect(X(-half), Y(half), 2 * half * ppm, 2 * half * ppm);
  ctx.strokeStyle = "#3a3d42";
  ctx.lineWidth = 1;
  for (let i = -3; i <= 3; i++) {
    ctx.beginPath();
    ctx.moveTo(X(i * tile), Y(-half));
    ctx.lineTo(X(i * tile), Y(half));
    ctx.moveTo(X(-half), Y(i * tile));
    ctx.lineTo(X(half), Y(i * tile));
    ctx.stroke();
  }
  // center line (alliance sides in AUTO)
  ctx.strokeStyle = "#55595f";
  ctx.setLineDash([6, 6]);
  ctx.beginPath();
  ctx.moveTo(X(0), Y(-half));
  ctx.lineTo(X(0), Y(half));
  ctx.stroke();
  ctx.setLineDash([]);
  // zones
  const rect = (r: { xMin: number; xMax: number; yMin: number; yMax: number }, color: string, alpha: number) => {
    ctx.globalAlpha = alpha;
    ctx.fillStyle = color;
    ctx.fillRect(X(m(r.xMin)), Y(m(r.yMax)), m(r.xMax - r.xMin) * ppm, m(r.yMax - r.yMin) * ppm);
    ctx.globalAlpha = 1;
  };
  for (const a of ["red", "blue"] as Alliance[]) {
    const c = css(a === "red" ? "--red" : "--blue");
    rect(ZONES.loading[a], c, 0.25);
    rect(ZONES.garden[a], c, 0.45);
  }
  // walls
  ctx.strokeStyle = "#8a8f96";
  ctx.lineWidth = 3;
  ctx.strokeRect(X(-half), Y(half), 2 * half * ppm, 2 * half * ppm);
  // alliance walls
  ctx.lineWidth = 4;
  ctx.strokeStyle = css("--red");
  ctx.beginPath();
  ctx.moveTo(X(-half), Y(-half));
  ctx.lineTo(X(-half), Y(half));
  ctx.stroke();
  ctx.strokeStyle = css("--blue");
  ctx.beginPath();
  ctx.moveTo(X(half), Y(-half));
  ctx.lineTo(X(half), Y(half));
  ctx.stroke();
  // flowers
  for (let i = 0; i < FLOWER.positions.length; i++) {
    const a = flowerAxis(i);
    ctx.fillStyle = "#6b5a2e";
    ctx.strokeStyle = "#c9a227";
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(X(m(a.x)), Y(m(a.y)), m(FLOWER.footprintRadiusIn) * ppm, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  }
  // audience label
  ctx.fillStyle = css("--text-secondary");
  ctx.font = `${Math.round(11 * (window.devicePixelRatio || 1))}px system-ui`;
  ctx.textAlign = "center";
  ctx.fillText("AUDIENCE", X(0), Y(-half) + 16 * (window.devicePixelRatio || 1));
}

function drawHive(t: number): void {
  if (!replay) return;
  // frame legs (top view)
  const hx = m(HIVE.frameWidthIn / 2);
  const hy = m(HIVE.frameDepthIn / 2);
  ctx.strokeStyle = "#777b82";
  ctx.lineWidth = 2;
  ctx.strokeRect(X(-hx), Y(hy), 2 * hx * ppm, 2 * hy * ppm);
  for (const a of ["red", "blue"] as Alliance[]) {
    const tilt = seriesAt(replay.hiveTilt[a].t, replay.hiveTilt[a].v, t) ?? replay.hiveTilt[a].v[0] ?? 0;
    const color = css(a === "red" ? "--red" : "--blue");
    for (const side of ["audience", "far"] as CellSide[]) {
      const f = cellFrame(a, side, tilt);
      const b = cellBox(f);
      // footprint: convex hull of the box corners projected to the floor
      const pts: { x: number; y: number }[] = [];
      for (const sx of [-1, 1]) for (const sy of [-1, 1]) for (const sz of [-1, 1]) {
        const p = { x: b.center.x, y: b.center.y };
        for (let k = 0; k < 3; k++) {
          const s = [sx, sy, sz][k]! * b.half[k]!;
          p.x += b.axes[k]!.x * s;
          p.y += b.axes[k]!.y * s;
        }
        pts.push(p);
      }
      const hull = convexHull(pts);
      const up = f.openingCenter.z > hivePivot(a).z;
      ctx.globalAlpha = up ? 0.55 : 0.2;
      ctx.fillStyle = color;
      poly(hull);
      ctx.fill();
      ctx.globalAlpha = 1;
      ctx.strokeStyle = color;
      ctx.lineWidth = up ? 2 : 1;
      ctx.stroke();
      // opening edge
      ctx.strokeStyle = up ? "#ffffff" : "#888";
      ctx.lineWidth = 2;
      ctx.beginPath();
      const o = f.opening;
      const lo = o.reduce((m0, p) => Math.min(m0, p.z), Infinity);
      const base = o.filter((p) => p.z < lo + 0.01);
      if (base.length >= 2) {
        ctx.moveTo(X(base[0]!.x), Y(base[0]!.y));
        ctx.lineTo(X(base[base.length - 1]!.x), Y(base[base.length - 1]!.y));
        ctx.stroke();
      }
      // AprilTags
      ctx.fillStyle = "#e8e8e8";
      for (const tag of f.tags) {
        const s = m(APRILTAG.sizeIn) * ppm * 0.5;
        ctx.fillRect(X(tag.center.x) - s / 2, Y(tag.center.y) - s / 2, s, s);
      }
    }
  }
}

function convexHull(p: { x: number; y: number }[]): { x: number; y: number }[] {
  const pts = [...p].sort((a, b) => a.x - b.x || a.y - b.y);
  const cross = (o: any, a: any, b: any) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const lower: any[] = [];
  for (const q of pts) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], q) <= 0) lower.pop();
    lower.push(q);
  }
  const upper: any[] = [];
  for (const q of pts.reverse()) {
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], q) <= 0) upper.pop();
    upper.push(q);
  }
  return lower.slice(0, -1).concat(upper.slice(0, -1));
}

function drawRobotShape(x: number, y: number, yaw: number, l: number, w: number, fill: string | null, stroke: string, dash = false, outline?: number[]): void {
  ctx.save();
  ctx.translate(X(x), Y(y));
  ctx.rotate(-yaw);
  ctx.setLineDash(dash ? [5, 4] : []);
  ctx.lineWidth = 2;
  if (outline && outline.length >= 6) {
    // a shape from photos: its footprint outline (canvas y is down: robot +y is -y here)
    ctx.beginPath();
    for (let i = 0; i < outline.length; i += 2) (i ? ctx.lineTo : ctx.moveTo).call(ctx, outline[i]! * ppm, -outline[i + 1]! * ppm);
    ctx.closePath();
    if (fill) {
      ctx.fillStyle = fill;
      ctx.fill();
    }
    ctx.strokeStyle = stroke;
    ctx.stroke();
    const front = Math.max(...outline.filter((_, i) => i % 2 === 0));
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(front * ppm, 0);
    ctx.stroke();
    ctx.restore();
    return;
  }
  if (fill) {
    ctx.fillStyle = fill;
    ctx.fillRect((-l / 2) * ppm, (-w / 2) * ppm, l * ppm, w * ppm);
  }
  ctx.strokeStyle = stroke;
  ctx.strokeRect((-l / 2) * ppm, (-w / 2) * ppm, l * ppm, w * ppm);
  // heading: front edge highlight + arrow
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.lineTo((l / 2) * ppm, 0);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo((l / 2) * ppm, (-w / 2) * ppm);
  ctx.lineTo((l / 2) * ppm, (w / 2) * ppm);
  ctx.lineWidth = 4;
  ctx.stroke();
  ctx.restore();
}

function draw(): void {
  fit();
  ctx.clearRect(0, 0, fieldCanvas.width, fieldCanvas.height);
  if (isOpen()) drawOpenFloor();
  else drawStaticField();
  if (!replay) return;
  const t = now;
  if (!isOpen()) drawHive(t);
  const robotObj = replay.scene.objects.find((o) => o.type === "robot")!;
  const allianceColor = css(robotObj.alliance === "blue" ? "--blue" : "--red");
  // trail
  const rt = replay.tracks.robot!;
  if ($<HTMLInputElement>("opt-trail").checked) {
    ctx.strokeStyle = allianceColor;
    ctx.globalAlpha = 0.5;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    const end = idx(rt.t, t);
    for (let i = 0; i <= end; i += 2) {
      const px = rt.p[i * 7]! / 1000;
      const py = rt.p[i * 7 + 1]! / 1000;
      i ? ctx.lineTo(X(px), Y(py)) : ctx.moveTo(X(px), Y(py));
    }
    ctx.stroke();
    ctx.globalAlpha = 1;
  }
  // planned path (from robot-side path following)
  for (const pl of replay.planned ?? []) {
    if (pl.t > t) continue;
    ctx.strokeStyle = "#c9a227";
    ctx.setLineDash([3, 4]);
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    pl.points.forEach(([px, py], i) => (i ? ctx.lineTo(X(px), Y(py)) : ctx.moveTo(X(px), Y(py))));
    ctx.stroke();
    ctx.setLineDash([]);
  }
  // elements on the field
  for (const o of replay.scene.objects) {
    if (o.type === "robot" || o.type === "hive") continue;
    const tr = replay.tracks[o.id];
    if (!tr) continue;
    const p = poseAt(tr, t);
    if (!p) continue;
    ctx.fillStyle = o.color ?? "#fff";
    ctx.strokeStyle = "#000";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(X(p.x), Y(p.y), Math.max(3, o.dims.r! * ppm), 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  }
  // shots
  const showPaths = $<HTMLInputElement>("opt-paths").checked;
  for (const s of replay.shots) {
    if (s.t > t || s.path.length < 3) continue;
    const n = s.path.length / 3;
    const k = Math.min(n, Math.floor((t - s.t) / 0.01) + 1);
    const inFlight = k < n;
    if (!inFlight && !showPaths) continue;
    ctx.strokeStyle = s.result === "cell" ? css("--good") : s.result === "flying" ? "#fff" : css("--critical");
    ctx.globalAlpha = inFlight ? 1 : 0.45;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    for (let i = 0; i < k; i++) {
      const px = s.path[i * 3]! / 1000;
      const py = s.path[i * 3 + 1]! / 1000;
      i ? ctx.lineTo(X(px), Y(py)) : ctx.moveTo(X(px), Y(py));
    }
    ctx.stroke();
    ctx.globalAlpha = 1;
    if (inFlight) {
      const px = s.path[(k - 1) * 3]! / 1000;
      const py = s.path[(k - 1) * 3 + 1]! / 1000;
      const pz = s.path[(k - 1) * 3 + 2]! / 1000;
      ctx.fillStyle = s.element === "pollen" ? "#f2c200" : s.element === "nectarBlue" ? "#2a5bd4" : "#d42a2a";
      ctx.beginPath();
      // drawn larger when higher (a cue for height in the top view)
      ctx.arc(X(px), Y(py), 3 + pz * 3, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  // camera view wedge
  if ($<HTMLInputElement>("opt-camera").checked && replay.camera.length) {
    const i = idx(replay.camera.map((c) => c.t), t);
    const c = i >= 0 ? replay.camera[i] : null;
    if (c && t - c.t < 0.2) {
      const [cx, cy, , fx, fy] = c.pose as [number, number, number, number, number, number];
      const yaw = Math.atan2(fy!, fx!);
      const half = (c.hfovDeg * Math.PI) / 360;
      const r = 1.2;
      ctx.fillStyle = c.tags.length ? "rgba(10,172,35,0.12)" : "rgba(200,200,200,0.08)";
      ctx.beginPath();
      ctx.moveTo(X(cx), Y(cy));
      ctx.lineTo(X(cx + r * Math.cos(yaw - half)), Y(cy + r * Math.sin(yaw - half)));
      ctx.lineTo(X(cx + r * Math.cos(yaw + half)), Y(cy + r * Math.sin(yaw + half)));
      ctx.closePath();
      ctx.fill();
    }
  }
  // ghost (robot's own pose estimate)
  if ($<HTMLInputElement>("opt-ghost").checked && replay.ghost) {
    const g = replay.ghost;
    const i = idx(g.t, t);
    if (replay.overlay) drawPath(g, t, css("--ghost"), [5, 4]);
    if (i >= 0) drawRobotShape(g.x[i]!, g.y[i]!, g.h[i]!, robotObj.dims.l!, robotObj.dims.w!, null, css("--ghost"), true, robotObj.outline);
  }
  // real robot (sim-vs-real overlay)
  if (replay.overlay && $<HTMLInputElement>("opt-overlay").checked) {
    const o = replay.overlay;
    drawPath(o, t, css("--real"), []);
    const i = idx(o.t, t);
    if (i >= 0) drawRobotShape(o.x[i]!, o.y[i]!, o.h[i]!, robotObj.dims.l!, robotObj.dims.w!, null, css("--real"), false, robotObj.outline);
  }
  // robot
  const rp = poseAt(rt, Math.max(t, rt.t[0]!));
  if (rp) drawRobotShape(rp.x, rp.y, rp.yaw, robotObj.dims.l!, robotObj.dims.w!, "rgba(74,79,87,0.85)", allianceColor, false, robotObj.outline);
  updatePanel();
  drawCharts();
}

// ------------------------------------------------------------------ side panel

function updatePanel(): void {
  if (!replay) return;
  const t = now;
  $("clock").textContent = t < 0 ? `INIT` : `${t.toFixed(1)} s`;
  $("phase").textContent = t < 0 ? "waiting for START" : isOpen() ? "" : t <= 30 ? "AUTO" : t <= 38 ? "transition" : "";
  $("time-label").textContent = `${t.toFixed(2)} s`;
  $<HTMLInputElement>("slider").value = String(t);
  const si = idx(replay.score.map((s) => s.t), t);
  const sc = si >= 0 ? replay.score[si]! : { red: 0, blue: 0 };
  $("score-red").textContent = String(sc.red);
  $("score-blue").textContent = String(sc.blue);
  const ti = idx(replay.telemetry.map((f) => f.t), t);
  $("telemetry").textContent = ti >= 0 ? replay.telemetry[ti]!.lines.join("\n") : "";
  for (const li of $("events").children) (li as HTMLElement).classList.toggle("past", Number((li as HTMLElement).dataset.t) <= t);
  drawCamera(t);
}

// ------------------------------------------------------------------ camera panel

const cameraImages = new Map<number, HTMLImageElement>();

/** The camera frame at time t: the recorded picture (faithful mode) and the frame's detections. */
function drawCamera(t: number): void {
  if (!replay || replay.camera.length === 0) return;
  const canvas = $<HTMLCanvasElement>("camera-canvas");
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  if (canvas.width !== Math.round(w * dpr)) {
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
  }
  const ctx = canvas.getContext("2d")!;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  const frames = replay.camera;
  const i = idx(frames.map((f) => f.t), t);
  const info = $("camera-info");
  if (i < 0) {
    info.textContent = "no frame yet";
    return;
  }
  const f = frames[i]!;
  const sx = w / f.width;
  const sy = h / f.height;
  // the latest recorded picture at or before this frame (pictures are recorded at a lower rate)
  let j = i;
  while (j >= 0 && !frames[j]!.image) j--;
  const pic = j >= 0 && f.t - frames[j]!.t < 0.5 ? frames[j]! : null;
  if (pic) {
    let img = cameraImages.get(j);
    if (!img) {
      img = new Image();
      img.onload = () => drawCamera(now);
      img.src = `data:image/png;base64,${pic.image}`;
      cameraImages.set(j, img);
    }
    if (img.complete && img.naturalWidth) ctx.drawImage(img, 0, 0, w, h);
  } else {
    // fast mode: the image frame with the principal-point crosshair
    ctx.strokeStyle = "rgba(255,255,255,0.12)";
    ctx.beginPath();
    ctx.moveTo(w / 2, 0);
    ctx.lineTo(w / 2, h);
    ctx.moveTo(0, h / 2);
    ctx.lineTo(w, h / 2);
    ctx.stroke();
  }
  ctx.lineWidth = 2;
  ctx.font = "11px system-ui, sans-serif";
  for (const d of f.tags) {
    const c = d.corners;
    ctx.strokeStyle = "#0aac23";
    ctx.beginPath();
    for (let k = 0; k < 4; k++) (k ? ctx.lineTo : ctx.moveTo).call(ctx, c[2 * k]! * sx, c[2 * k + 1]! * sy);
    ctx.closePath();
    ctx.stroke();
    const label = String(d.id);
    const lx = d.cx * sx - ctx.measureText(label).width / 2;
    const ly = Math.min(...[1, 3, 5, 7].map((k) => c[k]! * sy)) - 4;
    ctx.fillStyle = "rgba(0,0,0,0.6)";
    ctx.fillRect(lx - 2, ly - 10, ctx.measureText(label).width + 4, 13);
    ctx.fillStyle = "#efefef";
    ctx.fillText(label, lx, ly);
  }
  const near = f.tags.length ? ` · nearest ${Math.min(...f.tags.map((d) => d.range)).toFixed(0)} in` : "";
  info.textContent = `${f.cam} · ${f.t.toFixed(2)} s · ${f.tags.length} tag${f.tags.length === 1 ? "" : "s"}${near}${pic && pic !== f ? ` · picture ${pic.t.toFixed(2)} s` : ""}`;
}

function renderResult(): void {
  const r = replay!.result as any;
  const dl = $("result");
  dl.innerHTML = "";
  const row = (k: string, v: string, bad = false) => {
    const dt = document.createElement("dt");
    dt.textContent = k;
    const dd = document.createElement("dd");
    dd.textContent = v;
    if (bad) dd.className = "bad";
    dl.append(dt, dd);
  };
  if (isOpen()) {
    row("environment", "open floor (no field, no match timer)");
    const s = r.sysid;
    if (s) {
      row("sim vs real", `${Math.round(s.passRate * 100)}% of tests within tolerance`, !s.pass);
      row("measured by", s.reference);
      row("tolerance", `max(${s.tolerance.in} in, ${s.tolerance.pct}%) / max(${s.tolerance.deg} deg, ${s.tolerance.pct}%)`);
    } else row("loop rate", `${Math.round(r.loopHz)} Hz`);
    if (r.crashed) row("crashed", r.crashed.split("\n")[0], true);
    return;
  }
  row("AUTO points", String(r.autoPoints));
  row("LEAVE / PARK", `${r.leave ? "yes" : "no"} / ${r.park ? "yes" : "no"}`);
  row("TIPs", r.tips ? `${r.tips} (${r.tipTimes.join(", ")} s)` : "0");
  row("shots", `${r.shotsFired} fired, ${r.shotsInCell} in our CELL`);
  row("loop rate", `${Math.round(r.loopHz)} Hz`);
  if (r.crashed) row("crashed", r.crashed.split("\n")[0], true);
  for (const v of [...r.startViolations, ...r.violations]) row("rule", v, true);
  if (r.crossedCenter) row("note", "crossed the center line", true);
}

const EVENT_LABEL: Record<string, string> = {
  init_done: "INIT done",
  shot: "shot",
  cell: "into CELL",
  hive_hit: "hit HIVE",
  land: "ball landed",
  out: "out of field",
  drop: "dropped (flywheel too slow)",
  intake: "intake",
  tip_start: "HIVE tipping",
  tip: "HIVE tipped",
  auto_end: "AUTO over",
  opmode_end: "OpMode ended",
  crash: "CRASH",
  crossed_center: "crossed center",
  test: "test:",
  hive_contact: "touched HIVE",
};

function renderEvents(): void {
  const ol = $("events");
  ol.innerHTML = "";
  for (const e of replay!.events) {
    if (e.t < -50) continue;
    const li = document.createElement("li");
    li.dataset.t = String(e.t);
    const extra =
      e.type === "shot" ? ` ${e.element} @ ${Number(e.speed).toFixed(1)} m/s` : e.type === "cell" || e.type === "tip" ? ` ${e.alliance}` : e.type === "crash" ? ` ${e.message}` : e.type === "test" ? ` ${e.name}` : "";
    li.innerHTML = `<span class="t">${e.t.toFixed(2)}</span><span></span>`;
    li.lastElementChild!.textContent = (EVENT_LABEL[e.type] ?? e.type) + extra;
    li.onclick = () => seek(e.t);
    ol.append(li);
  }
}

function renderMarkers(): void {
  const box = $("markers");
  box.innerHTML = "";
  const colors: Record<string, string> = { shot: "#ffffff", cell: css("--good"), tip: "#c9a227", crash: css("--critical"), auto_end: "#9c9c9c" };
  for (const e of replay!.events) {
    const c = colors[e.type];
    if (!c || e.t < tMin) continue;
    const s = document.createElement("span");
    s.style.left = `${((e.t - tMin) / (tMax - tMin)) * 100}%`;
    s.style.background = c;
    s.title = `${e.t.toFixed(2)} s ${EVENT_LABEL[e.type] ?? e.type}`;
    box.append(s);
  }
}

// ------------------------------------------------------------------ charts

interface Series {
  label: string;
  t: number[];
  v: number[];
  color: string;
  dash?: boolean;
}
interface Chart {
  canvas: HTMLCanvasElement;
  series: Series[];
  yMin: number;
  yMax: number;
  unit: string;
  hoverT: number | null;
}
const charts: Chart[] = [];

let flyLauncher: string | null = null;

function setupCharts(): void {
  charts.length = 0;
  const ch = replay!.channels;
  const fly: Series[] = [];
  const launchers = Object.keys(ch)
    .filter((k) => k.startsWith("flywheel."))
    .map((k) => k.slice("flywheel.".length))
    // only launchers that did something
    .filter((n) => ch[`flywheel.${n}`]!.v.some((v) => Math.abs(v) > 20));
  const hasReal = launchers.some((n) => ch[`real:flywheel.${n}`]);
  const pick = $<HTMLSelectElement>("fly-pick");
  if (hasReal) {
    // sim vs real: one launcher at a time (simulated, measured, target)
    if (!flyLauncher || !launchers.includes(flyLauncher)) flyLauncher = launchers[0] ?? null;
    pick.innerHTML = launchers.map((n) => `<option${n === flyLauncher ? " selected" : ""}>${n}</option>`).join("");
    pick.hidden = launchers.length < 2;
    const n = flyLauncher!;
    fly.push({ label: "simulated", t: ch[`flywheel.${n}`]!.t, v: ch[`flywheel.${n}`]!.v, color: css("--series-1") });
    const real = ch[`real:flywheel.${n}`];
    if (real) fly.push({ label: "real robot", t: real.t, v: real.v, color: css("--real") });
    const tgt = ch[`flywheelTarget.${n}`];
    if (tgt) fly.push({ label: "target", t: tgt.t, v: tgt.v, color: css("--reference"), dash: true });
  } else {
    pick.hidden = true;
    const colors = [css("--series-1"), css("--series-2")];
    launchers.slice(0, 2).forEach((n, i) => {
      fly.push({ label: n, t: ch[`flywheel.${n}`]!.t, v: ch[`flywheel.${n}`]!.v, color: colors[i]! });
      const tgt = ch[`flywheelTarget.${n}`];
      if (tgt) fly.push({ label: `${n} target`, t: tgt.t, v: tgt.v, color: css("--reference"), dash: true });
    });
  }
  const legend = (s: Series[]) => s.map((x) => `<span><i class="${x.dash ? "dash" : ""}" style="background:${x.color}"></i>${x.label}</span>`).join("");
  $("fly-legend").innerHTML = fly.length ? legend(fly) : "<span>no launcher activity</span>";
  charts.push(makeChart($<HTMLCanvasElement>("chart-fly"), fly, "ticks/s"));
  const batt: Series[] = [];
  if (ch["battery"]) batt.push({ label: "simulated", t: ch["battery"].t, v: ch["battery"].v, color: css("--series-1") });
  if (ch["real:battery"]) batt.push({ label: "real robot", t: ch["real:battery"].t, v: ch["real:battery"].v, color: css("--real") });
  $("batt-legend").innerHTML = batt.length > 1 ? legend(batt) : "";
  charts.push(makeChart($<HTMLCanvasElement>("chart-batt"), batt, "V"));
}

$<HTMLSelectElement>("fly-pick").onchange = (e) => {
  flyLauncher = (e.target as HTMLSelectElement).value;
  setupCharts();
  drawCharts();
};

function makeChart(canvas: HTMLCanvasElement, series: Series[], unit: string): Chart {
  let yMin = Infinity;
  let yMax = -Infinity;
  for (const s of series) for (const v of s.v) {
    yMin = Math.min(yMin, v);
    yMax = Math.max(yMax, v);
  }
  if (!Number.isFinite(yMin)) [yMin, yMax] = [0, 1];
  if (unit === "ticks/s") yMin = Math.min(0, yMin);
  const pad = (yMax - yMin) * 0.08 || 1;
  const c: Chart = { canvas, series, yMin: yMin - (unit === "V" ? pad : 0), yMax: yMax + pad, unit, hoverT: null };
  canvas.onmousemove = (ev) => {
    const r = canvas.getBoundingClientRect();
    const L = 44;
    const f = (ev.clientX - r.left - L) / (r.width - L - 6);
    c.hoverT = tMin + Math.max(0, Math.min(1, f)) * (tMax - tMin);
    drawCharts();
    const tip = $("tooltip");
    const lines = [`t ${c.hoverT.toFixed(2)} s`, ...c.series.map((s) => `${s.label}: ${fmt(seriesAt(s.t, s.v, c.hoverT!))} ${unit}`)];
    tip.textContent = lines.join("\n");
    tip.style.whiteSpace = "pre";
    tip.hidden = false;
    tip.style.left = `${Math.min(ev.clientX + 14, innerWidth - 220)}px`;
    tip.style.top = `${ev.clientY - 60}px`;
  };
  canvas.onmouseleave = () => {
    c.hoverT = null;
    $("tooltip").hidden = true;
    drawCharts();
  };
  canvas.onclick = () => c.hoverT !== null && seek(c.hoverT);
  return c;
}

const fmt = (v: number | null) => (v === null ? "–" : Math.abs(v) >= 100 ? v.toFixed(0) : v.toFixed(2));

function drawCharts(): void {
  for (const c of charts) {
    const cv = c.canvas;
    const dpr = window.devicePixelRatio || 1;
    const r = cv.getBoundingClientRect();
    cv.width = Math.round(r.width * dpr);
    cv.height = Math.round(r.height * dpr);
    const g = cv.getContext("2d")!;
    g.scale(dpr, dpr);
    const W = r.width;
    const H = r.height;
    const L = 44;
    const R = 6;
    const T = 6;
    const B = 16;
    const px = (t: number) => L + ((t - tMin) / (tMax - tMin)) * (W - L - R);
    const py = (v: number) => T + (1 - (v - c.yMin) / (c.yMax - c.yMin)) * (H - T - B);
    // recessive grid + axis labels
    g.strokeStyle = "#2c2f34";
    g.fillStyle = css("--text-secondary");
    g.font = "10px system-ui";
    g.lineWidth = 1;
    g.textAlign = "right";
    for (let k = 0; k <= 2; k++) {
      const v = c.yMin + ((c.yMax - c.yMin) * k) / 2;
      g.beginPath();
      g.moveTo(L, py(v));
      g.lineTo(W - R, py(v));
      g.stroke();
      g.fillText(fmt(v), L - 4, py(v) + 3);
    }
    g.textAlign = "center";
    const span = tMax - Math.max(0, tMin);
    const step = span <= 40 ? 10 : span <= 100 ? 20 : span <= 250 ? 50 : 100;
    for (let tt = 0; tt <= tMax; tt += step) g.fillText(`${tt}`, px(tt), H - 3);
    // series: 2px lines
    for (const s of c.series) {
      g.strokeStyle = s.color;
      g.lineWidth = 2;
      g.setLineDash(s.dash ? [4, 3] : []);
      g.lineJoin = "round";
      g.beginPath();
      s.t.forEach((t, i) => (i ? g.lineTo(px(t), py(s.v[i]!)) : g.moveTo(px(t), py(s.v[i]!))));
      g.stroke();
    }
    g.setLineDash([]);
    // playhead
    g.strokeStyle = css("--text-primary");
    g.lineWidth = 1;
    g.beginPath();
    g.moveTo(px(now), T);
    g.lineTo(px(now), H - B);
    g.stroke();
    // hover crosshair + markers
    if (c.hoverT !== null) {
      g.strokeStyle = css("--text-secondary");
      g.setLineDash([2, 2]);
      g.beginPath();
      g.moveTo(px(c.hoverT), T);
      g.lineTo(px(c.hoverT), H - B);
      g.stroke();
      g.setLineDash([]);
      for (const s of c.series) {
        const v = seriesAt(s.t, s.v, c.hoverT);
        if (v === null) continue;
        g.fillStyle = s.color;
        g.strokeStyle = css("--surface-0");
        g.lineWidth = 2;
        g.beginPath();
        g.arc(px(c.hoverT), py(v), 4, 0, Math.PI * 2);
        g.fill();
        g.stroke();
      }
    }
  }
}

// ------------------------------------------------------------------ transport

function seek(t: number): void {
  now = Math.max(tMin, Math.min(tMax, t));
  draw();
}

let last = performance.now();
function tick(ts: number): void {
  const dt = (ts - last) / 1000;
  last = ts;
  if (playing && replay) {
    now += dt * speed;
    if (now >= tMax) {
      now = tMax;
      setPlaying(false);
    }
    draw();
  }
  requestAnimationFrame(tick);
}

function setPlaying(p: boolean): void {
  playing = p;
  if (p && now >= tMax) now = tMin;
  $("play").textContent = p ? "❚❚" : "▶";
}

$("play").onclick = () => setPlaying(!playing);
$<HTMLSelectElement>("speed").onchange = (e) => (speed = Number((e.target as HTMLSelectElement).value));
$<HTMLInputElement>("slider").oninput = (e) => seek(Number((e.target as HTMLInputElement).value));
$<HTMLSelectElement>("replay-select").onchange = (e) => loadByName((e.target as HTMLSelectElement).value);
$<HTMLInputElement>("file-input").onchange = (e) => {
  const f = (e.target as HTMLInputElement).files?.[0];
  if (f) loadFile(f);
};
for (const id of ["opt-paths", "opt-trail", "opt-ghost", "opt-camera", "opt-overlay"]) $(id).onchange = draw;
window.addEventListener("resize", draw);
window.addEventListener("keydown", (e) => {
  if ((e.target as HTMLElement).tagName === "SELECT") return;
  if (e.key === " ") {
    e.preventDefault();
    setPlaying(!playing);
  } else if (e.key === "ArrowRight") seek(now + (e.shiftKey ? 1 : 0.1));
  else if (e.key === "ArrowLeft") seek(now - (e.shiftKey ? 1 : 0.1));
});
document.body.addEventListener("dragover", (e) => e.preventDefault());
document.body.addEventListener("drop", (e) => {
  e.preventDefault();
  const f = e.dataTransfer?.files[0];
  if (f) loadFile(f);
});

requestAnimationFrame(tick);
refreshList();
