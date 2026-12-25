/**
 * Replay viewer: the field from above (or tilted and turned for a simple 3D look), robot,
 * elements, shots, HIVE state, telemetry, events, and channel charts, all driven by one match-time
 * cursor. Renders the replay format in src/replay/format.ts.
 */
import type { Replay, SceneObject, Track } from "../src/replay/format.ts";
import { FIELD, ROBOT_RULES, FLOWER, HIVE, ZONES, APRILTAG, ELEMENT, cellFloorOffsetIn, flowerAxis, flowerWallDir, m, type Alliance, type CellSide } from "../src/field/spec.ts";
import { cellFrame, hivePivot, restTilt } from "../src/field/hive.ts";
import { openingProfileM, upCellOf } from "../src/field/hiveMesh.ts";
import { add, cross, dot, norm, scale, sub, v3, type V3 } from "../src/field/geometry.ts";
import type { CameraMount } from "../src/replay/format.ts";
import { BALL_COLOR, BALL_KINDS, heldAt, heldTotal, idx, statusAt, type BotStatus, type Held } from "./bot-status.ts";
import { buildCameraFrame, decodable, paintCameraFrame, type Ball, type CameraFrame, type TagImages } from "./camera-view.ts";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
/** A theme colour; read once (getComputedStyle on every draw costs real time at 60 frames a second). */
const cssCache = new Map<string, string>();
const css = (v: string) => {
  let c = cssCache.get(v);
  if (c === undefined) cssCache.set(v, (c = getComputedStyle(document.documentElement).getPropertyValue(v).trim()));
  return c;
};
/** The times of a list of timed records, made once per list rather than on every frame. */
const timesCache = new WeakMap<object, number[]>();
const times = (a: { t: number }[]) => {
  let ts = timesCache.get(a);
  if (!ts) timesCache.set(a, (ts = a.map((x) => x.t)));
  return ts;
};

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
  // A replay asked for by name (a link, or the run just made) switches the bar to its bot and auto.
  const asked = select ?? new URLSearchParams(location.search).get("replay");
  const askedRec = asked ? list.find((r) => r.name === asked) : undefined;
  if (askedRec) chooseBotAndAuto(askedRec.meta.robot, askedRec.meta.javaClass);
  // Past runs: the single runs (not the batches, which the Optimization page shows) of the chosen
  // bot and auto, newest first. A replay linked from elsewhere (a batch, a variant) is listed too.
  const bot = runOpts ? runRobot().value : undefined;
  const fqn = runOpts ? runOpMode().value : undefined;
  const mine = (r: Listing) => r.meta.robot === bot && r.meta.javaClass === fqn;
  let shown = runOpts ? list.filter((r) => !r.name.includes("/") && mine(r)) : list;
  if (askedRec && !shown.includes(askedRec)) shown = [askedRec, ...shown];
  sel.innerHTML = "";
  if (!shown.length) sel.append(new Option(runOpts ? "(no runs yet: pick a Start and Simulate)" : "(no replays in runs/: run `bun sim run <OpMode>`, or drop a replay file here)", ""));
  for (const r of shown) {
    const pts = r.result?.autoPoints ?? "?";
    const start = String((r.meta.scenario as any)?.id ?? "?");
    const when = new Date(r.meta.createdAt).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
    const other = runOpts && !mine(r) ? `${r.meta.opmode} · ${r.meta.robot ?? "?"} · ` : "";
    const crashed = r.result?.crashed ? " · CRASHED" : "";
    const opt = new Option(`${other}${start} · ${pts} pts${crashed} · ${when} · ${versionTag(r)}`, r.name);
    opt.title = r.meta.code ? `code version ${r.meta.code.version}${r.meta.code.commit ? `, commit ${r.meta.code.commit.slice(0, 7)}` : ""}${r.meta.code.dirty ? ", uncommitted changes" : ""}` : "made before code versions were recorded";
    sel.append(opt);
  }
  sel.disabled = !shown.length;
  const want = askedRec ? askedRec.name : shown[0]?.name;
  if (want) {
    sel.value = want;
    if (want !== loadedName) await loadByName(want);
  } else clearReplay();
  updateAutosLink();
}

/** "current" when the replay ran the auto's code as it is now, else its version; "version unknown" for older replays. */
function versionTag(r: Listing): string {
  const v = r.meta.code?.version;
  if (!v) return "version unknown";
  const cur = runOpts?.opmodes.find((o) => o.fqn === r.meta.javaClass)?.version;
  return v === cur ? `${v.slice(0, 8)} (current)` : `${v.slice(0, 8)} (older)`;
}

/** Points the Autos link at the chosen bot, and at the version on screen (or the chosen auto). */
function updateAutosLink(): void {
  const a = document.getElementById("to-autos") as HTMLAnchorElement | null;
  if (!a || !runOpts) return;
  const q = new URLSearchParams({ robot: runRobot().value });
  const fqn = runOpMode().value;
  if (fqn) q.set("open", `${fqn}|${replay?.meta.javaClass === fqn ? (replay.meta.code?.version ?? "") : ""}`);
  a.href = `/autos?${q}`;
}

/** Empties the field and the side panel: the chosen auto has no runs to show. */
function clearReplay(): void {
  replay = null;
  loadedName = "";
  setPlaying(false);
  now = 0;
  for (const id of ["result", "events", "markers", "fly-legend", "batt-legend"]) $(id).innerHTML = "";
  for (const id of ["telemetry", "phase", "time-label"]) $(id).textContent = "";
  $("clock").textContent = "–";
  $("score-red").textContent = $("score-blue").textContent = "0";
  $("camera-panel").hidden = true;
  charts.length = 0;
  for (const id of ["chart-fly", "chart-batt"]) {
    const cv = $<HTMLCanvasElement>(id);
    cv.getContext("2d")!.clearRect(0, 0, cv.width, cv.height);
  }
  const q = new URLSearchParams(location.search);
  q.delete("replay");
  history.replaceState(null, "", q.size ? `?${q}` : location.pathname);
  draw();
}

/** The saved replay on screen ("" for none, or one opened from a dropped file). */
let loadedName = "";

async function loadByName(name: string): Promise<void> {
  if (!name) return;
  const r = (await (await fetch(`/api/replays/${encodeURIComponent(name)}`)).json()) as Replay;
  const q = new URLSearchParams(location.search);
  q.set("replay", name);
  history.replaceState(null, "", `?${q}`);
  setReplay(r);
  loadedName = name;
}

async function loadFile(f: File): Promise<void> {
  let text: string;
  if (f.name.endsWith(".gz")) {
    const ds = f.stream().pipeThrough(new DecompressionStream("gzip"));
    text = await new Response(ds).text();
  } else text = await f.text();
  setReplay(JSON.parse(text));
  loadedName = "";
  const sel = $<HTMLSelectElement>("replay-select");
  sel.prepend(new Option(`${f.name} (dropped file)`, ""));
  sel.value = "";
  sel.disabled = false;
}

function setReplay(r: Replay): void {
  replay = r;
  scoreboardKey = "";
  tMin = Math.min(-0.5, ...r.tracks.robot!.t.slice(0, 1));
  tMax = r.meta.durationS;
  now = 0;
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
  const hasCam = r.camera.length > 0 || (r.meta.cameras?.length ?? 0) > 0;
  $("toggle-camera").hidden = r.camera.length === 0;
  $("camera-panel").hidden = !hasCam;
  const faithful = r.camera.some((c) => c.image);
  const src = $<HTMLSelectElement>("camera-source");
  src.hidden = !faithful;
  src.value = "live";
  $("camera-mode").textContent = !r.camera.length ? "(not streaming)" : faithful ? "(faithful mode)" : "(fast mode)";
  cameraImages.clear();
  camView.zoom = 1;
  $("overlay-label").textContent = r.overlay ? `real robot (${r.overlay.source})` : "";
  setupCharts();
  if (new URLSearchParams(location.search).get("cam") === "big" && hasCam && !document.body.classList.contains("cam-big")) $("camera-expand").click();
  // ?zoom=4&at=320,150: open the camera view zoomed in around a sensor pixel
  const zq = Number(new URLSearchParams(location.search).get("zoom"));
  if (zq > 1) {
    const [u, v] = (new URLSearchParams(location.search).get("at") ?? "320,240").split(",").map(Number);
    camView.zoom = Math.min(12, zq);
    camView.x0 = (u ?? 320) - 320 / camView.zoom;
    camView.y0 = (v ?? 240) - 240 / camView.zoom;
  }
  const t0 = Number(new URLSearchParams(location.search).get("t"));
  if (Number.isFinite(t0) && t0 !== 0) now = Math.max(tMin, Math.min(tMax, t0));
  draw();
}

// ------------------------------------------------------------------ sampling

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
const isTeleop = () => replay?.meta.environment === "teleop";
/** TELEOP practice: our robot alone, no match clock or score (meta.teleop.mode; older replays are matches). */
const isPractice = () => isTeleop() && replay?.meta.teleop?.mode === "practice";
const mmss = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
/** Live TELEOP: the period length (the match may be ended early). */
let teleopPeriodS = 120;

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

// ------------------------------------------------------------------ 3D view
//
// The field can be tilted and turned: an orthographic camera, so the floor (and any plane parallel
// to it) maps to the screen by an affine transform. The flat drawing code below draws in top-view
// pixels (X, Y); ground(h) sets the canvas transform that lays that drawing on the plane at height
// h. Things with height (walls, flowers, the HIVE, the robot's sides, balls in the air, shot arcs)
// are projected point by point with P() and painted back to front. No WebGL, no per-pixel work:
// a frame costs the same few hundred canvas calls as the flat view.

/** Camera: turn about the vertical (rad) and tilt away from straight down (rad); 0, 0 = top view. */
const cam = { yaw: 0, tilt: 0 };
const MAX_TILT = (80 * Math.PI) / 180;
const PRESET_3D = { yaw: 0, tilt: (55 * Math.PI) / 180 };
let cyw = 1;
let syw = 0;
let ct = 1;
let st = 0;
/** Screen point of the view centre on the floor. */
let cx0 = 0;
let cy0 = 0;
const tilted = () => st > 1e-3;

/** Field point (m) -> canvas pixels. */
function P(x: number, y: number, z: number): [number, number] {
  const xr = x - view.cx;
  const yr = y - view.cy;
  return [cx0 + ppm * (cyw * xr - syw * yr), cy0 - ppm * (ct * (syw * xr + cyw * yr) + st * z)];
}

/** Distance from the camera along its view (larger = farther), for painting back to front. */
function depth(x: number, y: number, z: number): number {
  return (syw * (x - view.cx) + cyw * (y - view.cy)) * st - z * ct;
}

/** Lays the top-view drawing (X, Y pixels) on the horizontal plane at height h (m). */
function ground(h = 0): void {
  ctx.setTransform(cyw, -ct * syw, syw, ct * cyw, cx0 - cyw * cx0 - syw * cy0, cy0 + ct * syw * cx0 - ct * cyw * cy0 - ppm * h * st);
}
/** Back to plain canvas pixels, for P(). */
const screen = () => ctx.setTransform(1, 0, 0, 1, 0, 0);

function fit(): void {
  const r = fieldCanvas.getBoundingClientRect();
  const dpr = window.devicePixelRatio || 1;
  const w = Math.round(r.width * dpr);
  const h = Math.round(r.height * dpr);
  // resizing a canvas reallocates it: only when the size changed
  if (fieldCanvas.width !== w || fieldCanvas.height !== h) {
    fieldCanvas.width = w;
    fieldCanvas.height = h;
  }
  cyw = Math.cos(cam.yaw);
  syw = Math.sin(cam.yaw);
  ct = Math.cos(cam.tilt);
  st = Math.sin(cam.tilt);
  // fit the turned square, and the tallest thing on it (the raised HIVE cells, or the robot)
  const span = view.size * (Math.abs(cyw) + Math.abs(syw));
  const tall = isOpen() ? 0.5 : 1.8;
  ppm = Math.min((w - 40 * dpr) / span, (h - 40 * dpr) / (span * ct + tall * st));
  cx0 = w / 2;
  cy0 = h / 2 - 8 * dpr + (tall * st * ppm) / 2;
  ox = cx0 - view.cx * ppm;
  oy = cy0 + view.cy * ppm;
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
  // audience label
  ctx.fillStyle = css("--text-secondary");
  ctx.font = `${Math.round(11 * (window.devicePixelRatio || 1))}px system-ui`;
  ctx.textAlign = "center";
  ctx.fillText("AUDIENCE", X(0), Y(-half) + 16 * (window.devicePixelRatio || 1));
}

/** A closed polygon in canvas pixels (from P()). */
function spoly(pts: [number, number][]): void {
  ctx.beginPath();
  pts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
  ctx.closePath();
}

/**
 * The perimeter walls standing up (tilted views), see-through so nothing hides behind them.
 * Everything on the field is inside the walls, so the walls whose inner face the camera sees
 * ("far") are painted before it and the ones it sees from outside ("near") after it: painting a
 * near wall first would put the robot and FLOWERs beside it in front of it, i.e. outside the field.
 */
function drawWalls3D(pass: "far" | "near"): void {
  const half = m(FIELD.halfIn);
  const hw = m(FIELD.wallHeightIn);
  const grey = "#8a8f96";
  // x0, y0, x1, y1, colour, outward normal
  const walls: [number, number, number, number, string, number, number][] = [
    [-half, -half, half, -half, grey, 0, -1],
    [-half, half, half, half, grey, 0, 1],
    [-half, -half, -half, half, css("--red"), -1, 0],
    [half, -half, half, half, css("--blue"), 1, 0],
  ];
  screen();
  for (const [x0, y0, x1, y1, c, nx, ny] of walls) {
    // depth() grows along (syw, cyw): a wall facing out against it is nearer than the field
    const near = nx * syw + ny * cyw < 0;
    if (near !== (pass === "near")) continue;
    spoly([P(x0, y0, 0), P(x1, y1, 0), P(x1, y1, hw), P(x0, y0, hw)]);
    ctx.globalAlpha = near ? 0.24 : 0.16;
    ctx.fillStyle = c;
    ctx.fill();
    ctx.globalAlpha = 1;
    ctx.strokeStyle = c;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(...P(x0, y0, hw));
    ctx.lineTo(...P(x1, y1, hw));
    ctx.stroke();
    ctx.strokeStyle = grey;
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (const [x, y] of [[x0, y0], [x1, y1]] as const) {
      ctx.moveTo(...P(x, y, 0));
      ctx.lineTo(...P(x, y, hw));
    }
    ctx.stroke();
  }
}

// ---- solids: what the FLOWERs and the HIVE are built from

/** Painter's-list callback, as in draw(): order (top view), depth (tilted), paint. */
type AddItem = (order: number, d: number, paint: () => void) => void;

/** The direction the camera looks along (field frame): a face whose normal points against it is seen. */
const viewDir = (): V3 => v3(st * syw, st * cyw, -ct);
const LIGHT = norm(v3(-0.35, -0.55, 0.75));
const depthOf = (p: V3) => depth(p.x, p.y, p.z);
const PV = (p: V3) => P(p.x, p.y, p.z);
const centroid = (pts: V3[]) => scale(pts.reduce((s, p) => add(s, p), v3(0, 0, 0)), 1 / pts.length);

/** Fills the current path with a colour, darkened the more its normal turns from the light. */
function shadedFill(color: string, n: V3, alpha: number): void {
  const lum = 0.55 + 0.45 * Math.abs(dot(n, LIGHT));
  ctx.globalAlpha = alpha;
  ctx.fillStyle = color;
  ctx.fill();
  ctx.globalAlpha = alpha * (1 - lum) * 0.9;
  ctx.fillStyle = "#000";
  ctx.fill();
  ctx.globalAlpha = 1;
}

/** An opaque box (centre, unit axes, half sizes): the faces that look at the camera, shaded. */
function drawSolidBox(c: V3, ax: [V3, V3, V3], h: [number, number, number], fill: string, stroke: string): void {
  screen();
  const vd = viewDir();
  for (let k = 0; k < 3; k++) for (const s of [-1, 1]) {
    const n = scale(ax[k]!, s);
    if (dot(n, vd) > -1e-6) continue;
    const i = (k + 1) % 3;
    const j = (k + 2) % 3;
    const f = add(c, scale(n, h[k]!));
    const corner = (a: number, b: number) => PV(add(f, add(scale(ax[i]!, a * h[i]!), scale(ax[j]!, b * h[j]!))));
    spoly([corner(-1, -1), corner(1, -1), corner(1, 1), corner(-1, 1)]);
    shadedFill(fill, n, 1);
    ctx.strokeStyle = stroke;
    ctx.lineWidth = 1;
    ctx.stroke();
  }
}

/** Screen outline of an upright (possibly tapered) cylinder: hull of its two end circles. */
function cylinderOutline(x: number, y: number, r0: number, z0: number, r1: number, z1: number): [number, number][] {
  const pts: { x: number; y: number }[] = [];
  for (let k = 0; k < 32; k++) {
    const a = (k / 32) * Math.PI * 2;
    for (const [r, z] of [[r0, z0], [r1, z1]] as const) {
      const [px, py] = P(x + r * Math.cos(a), y + r * Math.sin(a), z);
      pts.push({ x: px, y: py });
    }
  }
  return convexHull(pts).map((q) => [q.x, q.y]);
}

/** A ball drawn where it sits (no shadow: it rests on something). */
function restingBall(p: V3, r: number, color: string): void {
  screen();
  ctx.fillStyle = color;
  ctx.strokeStyle = "#000";
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.arc(...PV(p), Math.max(2, r * ppm), 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
}

// ---- FLOWER

/**
 * The FLOWER's dispenser, as drawn (estimates, not from the manual): a clear tube holding the
 * POLLEN stacked one above the other, up to the 4 in top opening with its petals, standing on
 * three posts on the wall side over a base plate. The bottom POLLEN rests on the plate in the gap
 * under the tube, open toward the field: that is the one a robot takes, and the stack drops down.
 */
const FLOWER_LOOK = {
  basePlateIn: 0.5,
  tubeRadiusIn: 1.75,
  postRadiusIn: 0.25,
  /** Clear height over the bottom POLLEN, up to the tube. */
  gapIn: 1.2,
  petals: 6,
  /** POLLEN in each FLOWER at the start (the simulator stages 4, out of the robot's reach). */
  pollen: 4,
} as const;

const FLOWER_COLOR: Record<string, string> = { p: ELEMENT.pollen.color, r: ELEMENT.nectarRed.color, b: ELEMENT.nectarBlue.color };

/** What FLOWER i holds at t, bottom first ("p", "r", "b"): from the replay, or the 4 POLLEN of the staging. */
function flowerKinds(i: number, t: number): string {
  const f = replay?.flowers?.[i];
  if (!f || !f.t.length) return "p".repeat(FLOWER_LOOK.pollen);
  const k = idx(f.t, t);
  return f.kinds[Math.max(0, k)] ?? "";
}

function drawFlower(i: number, kinds: string): void {
  const a = flowerAxis(i);
  const x = m(a.x);
  const y = m(a.y);
  const wd = flowerWallDir(i);
  const rBase = m(FLOWER.footprintRadiusIn);
  const plate = m(FLOWER_LOOK.basePlateIn);
  const rTube = m(FLOWER_LOOK.tubeRadiusIn);
  const rTop = m(FLOWER.topOpeningDiaIn) / 2;
  const top = m(FLOWER.topHeightIn);
  const rBall = m(ELEMENT.pollen.diaIn) / 2;
  // the tube starts just above the bottom POLLEN, so it can be pulled out from under the stack
  const tube0 = plate + 2 * rBall + m(FLOWER_LOOK.gapIn);
  const gold = "#c9a227";
  // base plate
  screen();
  spoly(cylinderOutline(x, y, rBase, 0, rBase, plate));
  ctx.fillStyle = "#5c4d27";
  ctx.fill();
  ground(plate);
  ctx.fillStyle = "#6b5a2e";
  ctx.strokeStyle = gold;
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.arc(X(x), Y(y), rBase * ppm, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
  // posts on the wall side (the field side stays open)
  screen();
  ctx.strokeStyle = "#b8a868";
  ctx.lineWidth = Math.max(1.5, 2 * m(FLOWER_LOOK.postRadiusIn) * ppm);
  const wa = Math.atan2(wd.y, wd.x);
  ctx.beginPath();
  for (const da of [-1.2, 0, 1.2]) {
    const px = x + rTube * Math.cos(wa + da);
    const py = y + rTube * Math.sin(wa + da);
    ctx.moveTo(...P(px, py, plate));
    ctx.lineTo(...P(px, py, tube0));
  }
  ctx.stroke();
  // the stack, bottom first (higher is nearer the camera, from above and tilted alike)
  let zk = plate;
  for (const c of kinds) {
    const r = c === "p" ? rBall : m(ELEMENT.nectarRed.diaIn) / 2;
    restingBall(v3(x, y, zk + r), r, FLOWER_COLOR[c] ?? ELEMENT.pollen.color);
    zk += 2 * r;
  }
  // the tube, clear: the stack shows through it
  screen();
  spoly(cylinderOutline(x, y, rTube, tube0, rTop, top));
  ctx.globalAlpha = 0.16;
  ctx.fillStyle = "#e8e8e8";
  ctx.fill();
  ctx.globalAlpha = 0.7;
  ctx.strokeStyle = "#d8d8d8";
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.globalAlpha = 1;
  ground(tube0);
  ctx.strokeStyle = "rgba(216,216,216,0.7)";
  ctx.beginPath();
  ctx.arc(X(x), Y(y), rTube * ppm, 0, Math.PI * 2);
  ctx.stroke();
  // petals around the top opening, and its rim
  ground(top);
  ctx.fillStyle = gold;
  ctx.strokeStyle = "#7a6216";
  ctx.lineWidth = 1;
  const petalLen = rBase - rTop + m(1);
  for (let k = 0; k < FLOWER_LOOK.petals; k++) {
    const ang = wa + Math.PI / FLOWER_LOOK.petals + (k / FLOWER_LOOK.petals) * Math.PI * 2;
    const d = rTop + petalLen / 2;
    ctx.beginPath();
    // ground() keeps the top view's handedness: field angle a is canvas angle -a
    ctx.ellipse(X(x + d * Math.cos(ang)), Y(y + d * Math.sin(ang)), (petalLen / 2) * ppm, m(1.1) * ppm, -ang, 0, Math.PI * 2);
    ctx.globalAlpha = 0.85;
    ctx.fill();
    ctx.globalAlpha = 1;
    ctx.stroke();
  }
  ctx.strokeStyle = gold;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.arc(X(x), Y(y), rTop * ppm, 0, Math.PI * 2);
  ctx.stroke();
}

// ---- HIVE

/** Bar along each HIVE's arm under its two CELLs (square tube, size estimated). */
const BAR_HALF_IN = 1;

/** The HIVE frame: base on the floor, an A-frame at each end, the top rail the HIVEs turn on. */
function addHiveFrame(addItem: AddItem): void {
  const hx = m(HIVE.frameWidthIn / 2);
  const hy = m(HIVE.frameDepthIn / 2);
  const top = m(HIVE.pivotHeightIn);
  const tube = m(HIVE.legTubeIn);
  const steel = "#777b82";
  const line = (a: V3, b: V3) => () => {
    screen();
    ctx.lineCap = "round";
    ctx.strokeStyle = "#3d4046";
    ctx.lineWidth = Math.max(2, tube * ppm) + 2;
    ctx.beginPath();
    ctx.moveTo(...PV(a));
    ctx.lineTo(...PV(b));
    ctx.stroke();
    ctx.strokeStyle = steel;
    ctx.lineWidth = Math.max(2, tube * ppm);
    ctx.stroke();
    ctx.lineCap = "butt";
  };
  const seg = (a: V3, b: V3) => addItem(0, depthOf(scale(add(a, b), 0.5)), line(a, b));
  for (const sx of [-1, 1]) {
    seg(v3(sx * hx, -hy, 0), v3(sx * hx, hy, 0));
    seg(v3(sx * hx, -hy, 0), v3(sx * hx, 0, top));
    seg(v3(sx * hx, hy, 0), v3(sx * hx, 0, top));
  }
  for (const sy of [-1, 1]) seg(v3(-hx, sy * hy, 0), v3(hx, sy * hy, 0));
  // the top rail in pieces, so each HIVE's hub paints over or under it in the right place
  const xs = [-hx, ...(["red", "blue"] as Alliance[]).map((a) => hivePivot(a).x), hx];
  for (let k = 0; k + 1 < xs.length; k++) seg(v3(xs[k]!, 0, top), v3(xs[k + 1]!, 0, top));
}

/**
 * One alliance's HIVE at its tilt (with no replay, at rest with its starting CELL up): its two CELLs, each a pentagonal
 * tube open at the front (floor, side walls, two roof panels, back wall) in thin see-through
 * plates, and the bar along the arm that joins them, hung from the pivot hub on the top rail.
 * Every plate is its own item, so balls in a CELL paint between its far and near plates.
 */
function addHive(a: Alliance, t: number, addItem: AddItem): void {
  const tilt = replay ? seriesAt(replay.hiveTilt[a].t, replay.hiveTilt[a].v, t) ?? replay.hiveTilt[a].v[0] ?? 0 : restTilt(upCellOf(a));
  const color = css(a === "red" ? "--red" : "--blue");
  const pv = hivePivot(a);
  const prof = openingProfileM();
  const depthM = m(HIVE.cellDepthIn);
  const halfArm = m(HIVE.armLengthIn / 2);
  const bar = m(BAR_HALF_IN);
  const far = cellFrame(a, "far", tilt);
  // the bar: under the CELL floors, the arm's full length, in three pieces (under each CELL, between)
  const barUp = -m(cellFloorOffsetIn()) - bar;
  const barAt = (s: number) => add3(pv, scale(far.up, barUp), scale(far.along, s));
  const barAx: [V3, V3, V3] = [far.right, far.along, far.up];
  const inner = halfArm - depthM;
  for (const [s0, s1] of [[-halfArm, -inner], [-inner, inner], [inner, halfArm]] as const) {
    const c = barAt((s0 + s1) / 2);
    addItem(0, depthOf(c), () => drawSolidBox(c, barAx, [bar, (s1 - s0) / 2, bar], "#8d9299", "#3d4046"));
  }
  // the hub: from the axle on the top rail down to the bar
  const hubC = add(pv, scale(far.up, barUp / 2));
  addItem(0, depthOf(hubC), () => drawSolidBox(hubC, barAx, [m(2), m(1.25), Math.abs(barUp) / 2 + bar], "#a3a8af", "#3d4046"));
  for (const side of ["audience", "far"] as CellSide[]) {
    const f = side === "far" ? far : cellFrame(a, side, tilt);
    const up = f.openingCenter.z > pv.z;
    const at = (r: number, u: number, back: number): V3 => add3(f.floorCenterAtOpening, add(scale(f.right, r), scale(f.up, u)), scale(f.along, -back));
    const mid = at(0, m(HIVE.openingHeightIn) / 2, depthM / 2);
    const plates: V3[][] = prof.map((p, k) => {
      const q = prof[(k + 1) % prof.length]!;
      return [at(p.r, p.u, 0), at(q.r, q.u, 0), at(q.r, q.u, depthM), at(p.r, p.u, depthM)];
    });
    plates.push(prof.map((p) => at(p.r, p.u, depthM)));
    plates.forEach((pts, k) => {
      const c = centroid(pts);
      let n = norm(cross(sub(pts[1]!, pts[0]!), sub(pts[pts.length - 1]!, pts[0]!)));
      if (dot(n, sub(c, mid)) < 0) n = scale(n, -1);
      addItem(0, depthOf(c), () => {
        screen();
        spoly(pts.map(PV));
        // the floor a little denser, so the bar under it reads as under it
        shadedFill(color, n, (up ? 0.3 : 0.16) * (k === 0 ? 1.8 : 1));
        ctx.strokeStyle = color;
        ctx.globalAlpha = up ? 0.9 : 0.5;
        ctx.lineWidth = 1;
        ctx.stroke();
        ctx.globalAlpha = 1;
        if (k === 0) drawCellTags(f);
      });
    });
    // the opening's rim: the front edges of the plates, a little nearer than the plates themselves
    const rim = prof.map((p) => at(p.r, p.u, 0));
    addItem(0, depthOf(centroid(rim)) - 1e-3, () => {
      screen();
      spoly(rim.map(PV));
      ctx.strokeStyle = up ? color : "#888";
      ctx.lineWidth = Math.max(2, m(0.6) * ppm);
      ctx.lineJoin = "round";
      ctx.stroke();
      ctx.lineJoin = "miter";
    });
  }
}

const add3 = (a: V3, b: V3, c: V3): V3 => add(add(a, b), c);

/** AprilTags on a CELL's underside: dashed outlines at their true size (3.25 in), with IDs. */
function drawCellTags(f: ReturnType<typeof cellFrame>): void {
  const dpr = window.devicePixelRatio || 1;
  ctx.strokeStyle = "rgba(232,232,232,0.7)";
  ctx.fillStyle = "rgba(232,232,232,0.85)";
  ctx.lineWidth = 1;
  ctx.setLineDash([3, 2]);
  ctx.font = `${Math.round(9 * dpr)}px system-ui`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  for (const tag of f.tags) {
    const h = m(APRILTAG.sizeIn) / 2;
    const c = tag.center;
    const corner = (sr: number, su: number) => P(c.x + tag.right.x * h * sr + tag.up.x * h * su, c.y + tag.right.y * h * sr + tag.up.y * h * su, c.z + tag.right.z * h * sr + tag.up.z * h * su);
    spoly([corner(-1, -1), corner(1, -1), corner(1, 1), corner(-1, 1)]);
    ctx.stroke();
    if (m(APRILTAG.sizeIn) * ppm > 14 * dpr) ctx.fillText(String(tag.id), ...P(c.x, c.y, c.z));
  }
  ctx.setLineDash([]);
  ctx.textBaseline = "alphabetic";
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

/** The robot's footprint on the floor (m): its outline from photos, or its l x w box. */
function footprint(x: number, y: number, yaw: number, l: number, w: number, outline?: number[]): { x: number; y: number }[] {
  const local: [number, number][] = [];
  if (outline && outline.length >= 6) for (let i = 0; i + 1 < outline.length; i += 2) local.push([outline[i]!, outline[i + 1]!]);
  else local.push([l / 2, w / 2], [-l / 2, w / 2], [-l / 2, -w / 2], [l / 2, -w / 2]);
  const c = Math.cos(yaw);
  const s = Math.sin(yaw);
  return local.map(([u, v]) => ({ x: x + u * c - v * s, y: y + u * s + v * c }));
}

/** The robot: in a tilted view a block h tall (the sides that face the camera, then its top). */
function drawRobot(x: number, y: number, yaw: number, l: number, w: number, h: number, fill: string, stroke: string, outline?: number[]): void {
  if (tilted() && h > 0) {
    const f = footprint(x, y, yaw, l, w, outline);
    let area = 0;
    f.forEach((p, i) => {
      const q = f[(i + 1) % f.length]!;
      area += p.x * q.y - q.x * p.y;
    });
    const ccw = area >= 0 ? 1 : -1;
    screen();
    ctx.lineWidth = 1;
    ctx.strokeStyle = stroke;
    f.forEach((p, i) => {
      const q = f[(i + 1) % f.length]!;
      // outward normal of this side, and how squarely it faces the camera
      const nx = (q.y - p.y) * ccw;
      const ny = -(q.x - p.x) * ccw;
      const facing = -(nx * syw + ny * cyw) / (Math.hypot(nx, ny) || 1);
      if (facing <= 0) return;
      const k = Math.round(38 + 34 * facing);
      spoly([P(p.x, p.y, 0), P(q.x, q.y, 0), P(q.x, q.y, h), P(p.x, p.y, h)]);
      ctx.fillStyle = `rgb(${k},${k + 3},${k + 8})`;
      ctx.fill();
      ctx.globalAlpha = 0.6;
      ctx.stroke();
      ctx.globalAlpha = 1;
    });
  }
  ground(tilted() ? h : 0);
  drawRobotShape(x, y, yaw, l, w, fill, stroke, false, outline);
}

const STATE_COLOR = { off: "#6b7078", slowing: "#6b7078", spinning: "#f0a020", ready: "#17c93a", firing: "#17c93a", reverse: "#e76624" } as const;

/**
 * Our robot's mechanisms on its top: chevrons at the intake running inward (green) or outward
 * (orange), and a ring at each launcher that fills as
 * the flywheel spins up (amber), turns green when ready and points out where it fires.
 */
function drawMechanisms(p: { x: number; y: number; yaw: number }, o: SceneObject, st: BotStatus, h: number, t: number): void {
  const mech = o.mechanisms!;
  ground(tilted() ? h : 0);
  ctx.save();
  ctx.translate(X(p.x), Y(p.y));
  ctx.rotate(-p.yaw);
  // robot +x is canvas +x, robot +y is canvas -y
  if (mech.intake) {
    const z = mech.intake;
    const front = z.x0 + z.x1 >= 0 ? 1 : -1;
    const edge = front * (o.dims.l! / 2) * ppm;
    const w = (z.y1 - z.y0) * ppm;
    const top = -z.y1 * ppm;
    const len = m(4) * ppm;
    if (st.intake === "in" || st.intake === "out") {
      const color = st.intake === "in" ? STATE_COLOR.ready : STATE_COLOR.reverse;
      const move = st.intake === "in" ? -front : front; // canvas x direction the elements go
      ctx.globalAlpha = 0.25;
      ctx.fillStyle = color;
      ctx.fillRect(Math.min(edge, edge + front * len), top, len, w);
      ctx.globalAlpha = 1;
      ctx.strokeStyle = color;
      ctx.lineWidth = Math.max(2, 0.012 * ppm);
      const a = Math.min(len / 3, w / 10);
      const phase = (((t * 2.5) % 1) + 1) % 1;
      const cx = edge + (front * len) / 2 + move * (phase - 0.5) * (len - 2 * a);
      ctx.beginPath();
      for (let k = 0; k < 4; k++) {
        const cy = top + (w * (k + 0.5)) / 4;
        ctx.moveTo(cx - move * a, cy - 1.3 * a);
        ctx.lineTo(cx + move * a, cy);
        ctx.lineTo(cx - move * a, cy + 1.3 * a);
      }
      ctx.stroke();
    }
  }
  mech.launchers.forEach((l, i) => {
    const s = st.launchers[i]!;
    const r = Math.max(5, m(1.7) * ppm);
    const cx = l.x * ppm;
    const cy = -l.y * ppm;
    ctx.fillStyle = "#1b1d21";
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.lineWidth = Math.max(2, 0.014 * ppm);
    ctx.strokeStyle = STATE_COLOR.off;
    ctx.stroke();
    if (s.state !== "off" && s.state !== "slowing") {
      ctx.strokeStyle = STATE_COLOR[s.state];
      ctx.beginPath();
      ctx.arc(cx, cy, r, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * (s.state === "spinning" ? Math.min(1, s.frac) : 1));
      ctx.stroke();
    }
    if (s.state === "ready" || s.state === "firing") {
      ctx.fillStyle = STATE_COLOR.ready;
      ctx.beginPath();
      ctx.arc(cx, cy, r * 0.55, 0, Math.PI * 2);
      ctx.fill();
    }
    if (s.state === "firing") {
      // an arrow the way it fires
      const ux = Math.cos(l.yaw);
      const uy = -Math.sin(l.yaw);
      const at = (d: number, side: number): [number, number] => [cx + ux * d - uy * side, cy + uy * d + ux * side];
      ctx.beginPath();
      ctx.moveTo(...at(r * 3, 0));
      ctx.lineTo(...at(r * 1.5, r));
      ctx.lineTo(...at(r * 1.5, -r));
      ctx.closePath();
      ctx.fill();
    }
  });
  ctx.restore();
}

/**
 * The FLOWER ramp, as drawn (estimates; its reach is the intake's capture zone): a plate as wide as
 * the intake, hinged at the robot's edge above the rollers. Down, it slopes to the floor ahead of
 * the intake, its lip under a FLOWER the robot is up against, so the bottom POLLEN rolls in; up, it
 * is folded back against the robot, clear of the intake.
 */
const RAMP_LOOK = { hingeIn: 3, lipIn: 0.15, color: "#35c4e8" } as const;

function drawRamp(p: { x: number; y: number; yaw: number }, o: SceneObject, down: boolean): void {
  const z = o.mechanisms!.intake!;
  const front = z.x0 + z.x1 >= 0 ? 1 : -1;
  const edge = front * (o.dims.l! / 2);
  const tip = front > 0 ? z.x1 : z.x0;
  const hinge = m(RAMP_LOOK.hingeIn);
  const len = Math.hypot(tip - edge, hinge);
  const c = Math.cos(p.yaw);
  const s = Math.sin(p.yaw);
  /** A point of the plate: u from the hinge (0) to the lip (1), v across it (0..1). */
  const at = (u: number, v: number): [number, number] => {
    const rx = down ? edge + (tip - edge) * u : edge + front * m(0.4);
    const ry = z.y0 + (z.y1 - z.y0) * v;
    const h = down ? hinge + (m(RAMP_LOOK.lipIn) - hinge) * u : hinge + len * u;
    return P(p.x + rx * c - ry * s, p.y + rx * s + ry * c, h);
  };
  const line = (a: [number, number], b: [number, number]) => {
    ctx.beginPath();
    ctx.moveTo(...a);
    ctx.lineTo(...b);
    ctx.stroke();
  };
  screen();
  spoly([at(0, 0), at(1, 0), at(1, 1), at(0, 1)]);
  ctx.globalAlpha = down ? 0.55 : 0.3;
  ctx.fillStyle = RAMP_LOOK.color;
  ctx.fill();
  ctx.globalAlpha = down ? 1 : 0.6;
  ctx.strokeStyle = RAMP_LOOK.color;
  ctx.lineWidth = Math.max(1, 0.006 * ppm);
  ctx.stroke();
  if (down) {
    // ribs down the slope, and the lip on the floor
    for (let k = 1; k < 6; k++) line(at(0, k / 6), at(1, k / 6));
    ctx.strokeStyle = "#d6f5fd";
    ctx.lineWidth = Math.max(2, 0.014 * ppm);
    line(at(1, 0), at(1, 1));
  }
  ctx.globalAlpha = 1;
}

/** The elements our robot holds, on it: how many (orange over the control limit, G407), and each as a ball. */
function drawHeld(p: { x: number; y: number }, o: SceneObject, held: Held, h: number): void {
  screen();
  const n = heldTotal(held);
  const size = Math.min(o.dims.l!, o.dims.w!) * ppm;
  const [cx, cy] = P(p.x, p.y, tilted() ? h : 0);
  const font = Math.max(12, size * 0.24);
  const rows: string[][] = [];
  const PER_ROW = 6;
  for (const kinds of [["pollen"], ["nectarRed", "nectarBlue"]] as (typeof BALL_KINDS)[]) {
    const balls = kinds.flatMap((k) => new Array<string>(held[k]).fill(BALL_COLOR[k]));
    for (let i = 0; i < balls.length; i += PER_ROW) rows.push(balls.slice(i, i + PER_ROW));
  }
  const r = Math.max(2.5, size * 0.06);
  const pitch = 2.3 * r;
  const height = font + rows.length * pitch;
  const y0 = cy - height / 2;
  ctx.save();
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.font = `700 ${font}px system-ui, sans-serif`;
  ctx.lineJoin = "round";
  ctx.lineWidth = font * 0.22;
  ctx.strokeStyle = "rgba(0,0,0,0.8)";
  ctx.fillStyle = n > ROBOT_RULES.controlLimit ? "#ff9d3c" : "#fff";
  ctx.strokeText(String(n), cx, y0 + font / 2);
  ctx.fillText(String(n), cx, y0 + font / 2);
  ctx.lineWidth = 1;
  ctx.strokeStyle = "#000";
  rows.forEach((row, i) =>
    row.forEach((color, k) => {
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(cx + (k - (row.length - 1) / 2) * pitch, y0 + font + (i + 0.5) * pitch, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }),
  );
  ctx.restore();
}

/** A ball at its height; a shadow under it when the view is tilted and it is off the floor. */
function drawBall(x: number, y: number, z: number, r: number, fill: string, stroke: string | null, rPx: number): void {
  if (tilted() && z > r * 1.5) {
    ground(0);
    ctx.fillStyle = "rgba(0,0,0,0.35)";
    ctx.beginPath();
    ctx.arc(X(x), Y(y), r * ppm, 0, Math.PI * 2);
    ctx.fill();
  }
  screen();
  ctx.fillStyle = fill;
  ctx.beginPath();
  ctx.arc(...P(x, y, z), rPx, 0, Math.PI * 2);
  ctx.fill();
  if (stroke) {
    ctx.strokeStyle = stroke;
    ctx.lineWidth = 1;
    ctx.stroke();
  }
}

/**
 * The field at the cursor. What has height (HIVE, robot, balls, FLOWERs) is painted back to front
 * when the view is tilted; from above it goes in a fixed order (the HIVE under everything, the
 * robot on top). What lies on the floor (trail, paths, ghost, camera wedge) is painted first.
 */
function draw(): void {
  fit();
  screen();
  ctx.clearRect(0, 0, fieldCanvas.width, fieldCanvas.height);
  ground(0);
  if (isOpen()) drawOpenFloor();
  else drawStaticField();
  if (tilted() && !isOpen()) drawWalls3D("far");
  const items: { order: number; d: number; paint: () => void }[] = [];
  const add = (order: number, d: number, paint: () => void) => items.push({ order, d, paint });
  const onFloor = Infinity;
  const t = now;
  if (!isOpen()) {
    for (let i = 0; i < FLOWER.positions.length; i++) {
      const a = flowerAxis(i);
      const kinds = flowerKinds(i, t);
      add(0, depth(m(a.x), m(a.y), m(FLOWER.topHeightIn) / 2), () => drawFlower(i, kinds));
    }
    addHiveFrame(add);
    for (const a of ["red", "blue"] as Alliance[]) addHive(a, t, add);
  }
  if (replay) addReplayItems(replay, t, add, onFloor);
  if (tilted()) items.sort((a, b) => (a.d === b.d ? 0 : b.d > a.d ? 1 : -1));
  // from above: by order, then lower things first (what lies on the floor keeps its place)
  else items.sort((a, b) => a.order - b.order || (a.d === b.d || !isFinite(a.d) || !isFinite(b.d) ? 0 : b.d - a.d));
  for (const it of items) it.paint();
  if (tilted() && !isOpen()) drawWalls3D("near");
  screen();
  if (!replay) return;
  updatePanel();
  drawCharts();
}

function addReplayItems(replay: Replay, t: number, add: (order: number, d: number, paint: () => void) => void, onFloor: number): void {
  const robotObj = replay.scene.objects.find((o) => o.type === "robot");
  if (!robotObj) return; // a live match before its first sample
  const allianceColor = css(robotObj.alliance === "blue" ? "--blue" : "--red");
  // trail
  const rt = replay.tracks.robot!;
  if ($<HTMLInputElement>("opt-trail").checked && rt.t.length) add(1, onFloor, () => {
    ground(0);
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
  });
  // planned path (from robot-side path following)
  for (const pl of replay.planned ?? []) {
    if (pl.t > t) continue;
    add(1, onFloor, () => {
      ground(0);
      ctx.strokeStyle = "#c9a227";
      ctx.setLineDash([3, 4]);
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      pl.points.forEach(([px, py], i) => (i ? ctx.lineTo(X(px), Y(py)) : ctx.moveTo(X(px), Y(py))));
      ctx.stroke();
      ctx.setLineDash([]);
    });
  }
  // elements on the field
  for (const o of replay.scene.objects) {
    if (o.type === "robot" || o.type === "hive") continue;
    const tr = replay.tracks[o.id];
    if (!tr) continue;
    const p = poseAt(tr, t);
    if (!p) continue;
    const r = o.dims.r!;
    add(2, depth(p.x, p.y, p.z), () => drawBall(p.x, p.y, p.z, r, o.color ?? "#fff", "#000", Math.max(3, r * ppm)));
  }
  // shots
  const showPaths = $<HTMLInputElement>("opt-paths").checked;
  for (const [si, s] of replay.shots.entries()) {
    if (s.t > t || s.path.length < 3) continue;
    const n = s.path.length / 3;
    const k = Math.min(n, Math.floor((t - s.t) / 0.01) + 1);
    // live, the path of a ball still in the air ends where it is now
    const inFlight = k < n || !!live?.flying.has(si);
    if (!inFlight && !showPaths) continue;
    add(3, onFloor, () => {
      screen();
      // in, flying, came back out of a CELL (or off its rim), missed
      ctx.strokeStyle = s.result === "cell" ? css("--good") : s.result === "flying" ? "#fff" : s.result === "bounced-out" || s.result === "rim-out" ? css("--series-2") : css("--critical");
      ctx.globalAlpha = inFlight ? 1 : 0.45;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      for (let i = 0; i < k; i++) {
        const q = P(s.path[i * 3]! / 1000, s.path[i * 3 + 1]! / 1000, s.path[i * 3 + 2]! / 1000);
        i ? ctx.lineTo(...q) : ctx.moveTo(...q);
      }
      ctx.stroke();
      ctx.globalAlpha = 1;
    });
    if (inFlight) {
      const px = s.path[(k - 1) * 3]! / 1000;
      const py = s.path[(k - 1) * 3 + 1]! / 1000;
      const pz = s.path[(k - 1) * 3 + 2]! / 1000;
      const color = s.element === "pollen" ? "#f2c200" : s.element === "nectarBlue" ? "#2a5bd4" : "#d42a2a";
      // true size (as the balls on the field); from above, a little larger when higher (a cue for height)
      const r = m((s.element === "pollen" ? ELEMENT.pollen : ELEMENT.nectarRed).diaIn) / 2;
      // from above it is over everything, our robot included, as it leaves the launcher
      add(6, depth(px, py, pz), () => drawBall(px, py, pz, r, color, "#fff", Math.max(3, r * ppm * (tilted() ? 1 : 1 + 0.3 * Math.max(0, pz)))));
    }
  }
  // camera view wedge
  if ($<HTMLInputElement>("opt-camera").checked && replay.camera.length) {
    const i = idx(times(replay.camera), t);
    const c = i >= 0 ? replay.camera[i] : null;
    if (c && t - c.t < 0.2) add(4, onFloor, () => {
      ground(0);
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
    });
  }
  // ghost (robot's own pose estimate), on the floor
  if ($<HTMLInputElement>("opt-ghost").checked && replay.ghost) {
    const g = replay.ghost;
    add(4, onFloor, () => {
      ground(0);
      const i = idx(g.t, t);
      if (replay.overlay) drawPath(g, t, css("--ghost"), [5, 4]);
      if (i >= 0) drawRobotShape(g.x[i]!, g.y[i]!, g.h[i]!, robotObj.dims.l!, robotObj.dims.w!, null, css("--ghost"), true, robotObj.outline);
    });
  }
  // real robot (sim-vs-real overlay), on the floor
  if (replay.overlay && $<HTMLInputElement>("opt-overlay").checked) {
    const o = replay.overlay;
    add(4, onFloor, () => {
      ground(0);
      drawPath(o, t, css("--real"), []);
      const i = idx(o.t, t);
      if (i >= 0) drawRobotShape(o.x[i]!, o.y[i]!, o.h[i]!, robotObj.dims.l!, robotObj.dims.w!, null, css("--real"), false, robotObj.outline);
    });
  }
  // robot
  const rp = rt.t.length ? poseAt(rt, Math.max(t, rt.t[0]!)) : null;
  const h = robotObj.dims.h ?? 0.35;
  if (rp) add(5, depth(rp.x, rp.y, h / 2), () => {
    drawRobot(rp.x, rp.y, rp.yaw, robotObj.dims.l!, robotObj.dims.w!, h, "rgba(74,79,87,0.85)", allianceColor, robotObj.outline);
    // driving: what each mechanism does, on the robot itself (the strip above the field says it in words)
    const st = isTeleop() ? statusAt(replay, robotObj, t) : null;
    if (st) drawMechanisms(rp, robotObj, st, h, t);
    const held = heldAt(replay, t);
    if (held) drawHeld(rp, robotObj, held, h);
  });
  // its FLOWER ramp: on the floor, so under a FLOWER (and, from above, under everything that stands);
  // tilted, it hides the robot's front or the robot hides it, whichever way the front faces
  const mech = robotObj.mechanisms;
  const rampAt = rp && mech?.ramp && mech.intake ? statusAt(replay, robotObj, t)?.ramp : null;
  if (rp && rampAt) {
    const front = mech!.intake!.x0 + mech!.intake!.x1 >= 0 ? 1 : -1;
    const away = front * (Math.cos(rp.yaw) * syw + Math.sin(rp.yaw) * cyw) > 0;
    const d = depth(rp.x, rp.y, h / 2) + (away ? 1 : -0.001);
    add(rampAt === "down" ? -1 : 4, d, () => drawRamp(rp, robotObj, rampAt === "down"));
  }
  // the other robots (alliance partner, opponents): their alliance's colour, lighter, with a label
  for (const o of replay.scene.objects) {
    if (o.type !== "robot" || o.id === "robot") continue;
    const tr = replay.tracks[o.id];
    if (!tr?.t.length) continue;
    const op = poseAt(tr, Math.max(t, tr.t[0]!));
    if (!op) continue;
    const oh = o.dims.h ?? 0.35;
    const stroke = css(o.alliance === "blue" ? "--blue" : "--red");
    add(5, depth(op.x, op.y, oh / 2), () => {
      drawRobot(op.x, op.y, op.yaw, o.dims.l!, o.dims.w!, oh, o.alliance === "blue" ? "rgba(42,91,212,0.35)" : "rgba(212,42,42,0.35)", stroke, o.outline);
      screen();
      const [lx, ly] = P(op.x, op.y, oh);
      ctx.font = "11px system-ui, sans-serif";
      ctx.textAlign = "center";
      ctx.fillStyle = "#fff";
      ctx.strokeStyle = "rgba(0,0,0,0.7)";
      ctx.lineWidth = 3;
      const label = o.label ?? o.id;
      ctx.strokeText(label, lx, ly - Math.max(14, (o.dims.l! / 2) * ppm) - 2);
      ctx.fillText(label, lx, ly - Math.max(14, (o.dims.l! / 2) * ppm) - 2);
    });
  }
}

// ------------------------------------------------------------------ side panel

function updatePanel(): void {
  if (!replay) return;
  const t = now;
  $("score").hidden = isPractice();
  if (isPractice()) {
    const period = (replay.result as any)?.teleop ? replay.meta.durationS - 3 : teleopPeriodS;
    $("clock").textContent = t < 0 ? "INIT" : mmss(Math.min(t, period));
    $("phase").textContent = t < 0 ? "waiting for START" : t > period ? "practice over" : "practice · driving";
  } else if (isTeleop()) {
    const period = (replay.result as any)?.teleop ? replay.meta.durationS - 3 : teleopPeriodS;
    const left = Math.max(0, period - t);
    $("clock").textContent = t < 0 ? "INIT" : `${Math.floor(left / 60)}:${String(Math.floor(left % 60)).padStart(2, "0")}`;
    $("phase").textContent = t < 0 ? "waiting for START" : t > period ? "match over" : left <= 60 ? "TELEOP · endgame" : "TELEOP";
  } else {
    $("clock").textContent = t < 0 ? `INIT` : `${t.toFixed(1)} s`;
    $("phase").textContent = t < 0 ? "waiting for START" : isOpen() ? "" : t <= 30 ? "AUTO" : t <= 38 ? "transition" : "";
  }
  $("time-label").textContent = `${t.toFixed(2)} s`;
  $<HTMLInputElement>("slider").value = String(t);
  const si = idx(times(replay.score), t);
  const sc = si >= 0 ? replay.score[si]! : { red: 0, blue: 0 };
  $("score-red").textContent = String(sc.red);
  $("score-blue").textContent = String(sc.blue);
  const ti = idx(times(replay.telemetry), t);
  $("telemetry").textContent = ti >= 0 ? replay.telemetry[ti]!.lines.join("\n") : "";
  for (const li of $("events").children) (li as HTMLElement).classList.toggle("past", Number((li as HTMLElement).dataset.t) <= t);
  renderScoreboard(t);
  onPanel?.(replay, t);
  drawCamera(t);
}

// ------------------------------------------------------------------ TELEOP scoreboard

type Detail = NonNullable<Replay["score"][number]["detail"]>;
const SCORE_ROWS: { key: keyof Detail["red"]; label: string; title: string }[] = [
  { key: "tips", label: "TIP", title: "20 per TIP of the alliance's HIVE" },
  { key: "cell", label: "CELL", title: "2 per element in the up-facing CELL" },
  { key: "flower", label: "FLOWER", title: "2 per scoring element in each FLOWER the alliance owns (top-most NECTAR)" },
  { key: "flowerBottom", label: "Bottom NECTAR", title: "5 per FLOWER whose bottom-most scoring NECTAR is the alliance's" },
  { key: "garden", label: "GARDEN", title: "1 per element in the alliance's GARDEN" },
  { key: "park", label: "PARK", title: "5 per robot in its LOADING ZONE at the end of the MATCH" },
  { key: "fouls", label: "Foul points", title: "points from the other alliance's fouls" },
];

/** Points awarded and taken away over the match, from the scoreboard's changes (cached per replay). */
const pointLogs = new WeakMap<object, { t: number; a: "red" | "blue"; label: string; delta: number; now: number }[]>();
function pointLog(r: Replay) {
  let log = pointLogs.get(r.score);
  if (log) return log;
  log = [];
  let prev: Detail | null = null;
  for (const s of r.score) {
    if (!s.detail) continue;
    for (const a of ["red", "blue"] as const)
      for (const row of SCORE_ROWS) {
        const d = s.detail[a][row.key] - (prev?.[a][row.key] ?? 0);
        if (d) log.push({ t: s.t, a, label: row.label, delta: d, now: s.detail[a].total });
      }
    prev = s.detail;
  }
  pointLogs.set(r.score, log);
  return log;
}

/** The TELEOP clock (time left of the 2:00) at match time t. */
const clockOf = (t: number, period: number) => {
  const left = Math.max(0, period - t);
  return `${Math.floor(left / 60)}:${String(Math.floor(left % 60)).padStart(2, "0")}`;
};

let scoreboardKey = "";
function renderScoreboard(t: number): void {
  const box = document.getElementById("scoreboard");
  if (!box || !replay) return;
  const si = idx(times(replay.score), t);
  const det = si >= 0 ? replay.score[si]!.detail : undefined;
  box.hidden = !isTeleop() || isPractice();
  if (box.hidden) return;
  const period = (replay.result as any)?.teleop ? replay.meta.durationS - 3 : teleopPeriodS;
  const fouls = replay.events.filter((e) => e.type === "foul" && e.t <= t);
  const log = pointLog(replay).filter((p) => p.t <= t);
  const key = `${si}|${fouls.length}|${log.length}|${t > period}`;
  if (key === scoreboardKey) return;
  scoreboardKey = key;
  const me = replay.scene.objects.find((o) => o.id === "robot")?.alliance ?? "red";
  const z = { tips: 0, cell: 0, flower: 0, flowerBottom: 0, garden: 0, park: 0, fouls: 0, total: 0, parking: 0 };
  const d = det ?? { red: z, blue: z };
  const esc = (s: string) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
  const cell = (v: number) => (v ? String(v) : `<span class="zero">0</span>`);
  let html = `<h3>Scoreboard</h3><table class="board"><thead><tr><th></th><th class="red">RED${me === "red" ? " (us)" : ""}</th><th class="blue">BLUE${me === "blue" ? " (us)" : ""}</th></tr></thead><tbody>`;
  for (const row of SCORE_ROWS) {
    let extra = ["", ""];
    if (row.key === "park" && t <= period) extra = (["red", "blue"] as const).map((a) => (d[a].parking ? `<span class="note" title="robots in the LOADING ZONE now; PARK counts at the end">${d[a].parking} in zone</span>` : ""));
    html += `<tr title="${esc(row.title)}"><td>${row.label}</td><td>${cell(d.red[row.key])}${extra[0]}</td><td>${cell(d.blue[row.key])}${extra[1]}</td></tr>`;
  }
  html += `</tbody><tfoot><tr><td>Total</td><td class="red">${d.red.total}</td><td class="blue">${d.blue.total}</td></tr></tfoot></table>`;
  html += `<h4>Penalties${fouls.length ? ` (${fouls.length})` : ""}</h4>`;
  if (!fouls.length) html += `<p class="none">none</p>`;
  else {
    html += `<ol class="pen">`;
    for (const f of fouls) {
      const who = typeof f.robot === "string" ? (replay.scene.objects.find((o) => o.id === f.robot)?.label ?? f.robot) : f.alliance === me ? "our robot" : "";
      const to = f.alliance === "red" ? "blue" : "red";
      html += `<li title="${esc(String(f.reason ?? ""))}"><span class="t">${clockOf(f.t, 120)}</span> <b>${esc(String(f.rule))}</b> ${f.alliance}${who ? ` · ${esc(who)}` : ""} <span class="${to}">+${f.points} ${to}</span></li>`;
    }
    html += `</ol>`;
  }
  html += `<h4>Points awarded</h4>`;
  if (!log.length) html += `<p class="none">none yet</p>`;
  else {
    html += `<ol class="log">`;
    for (const p of log.slice(-12).reverse()) html += `<li><span class="t">${clockOf(p.t, 120)}</span> <span class="${p.a}">${p.a}</span> ${p.label} <b class="${p.delta > 0 ? "up" : "down"}">${p.delta > 0 ? "+" : ""}${p.delta}</b> <span class="note">= ${p.now}</span></li>`;
    html += `</ol>`;
  }
  box.innerHTML = html;
}

// ------------------------------------------------------------------ camera panel

const cameraImages = new Map<number, HTMLImageElement>();

let tagImages: TagImages | null = null;
fetch("/api/tags")
  .then((r) => (r.ok ? r.json() : null))
  .then((j) => {
    tagImages = j;
    draw();
  })
  .catch(() => {});

/** Zoom and pan of the camera view: the sensor pixel at the view's top-left, and the magnification. */
const camView = { zoom: 1, x0: 0, y0: 0 };
const camOff = document.createElement("canvas");

/** The camera at time t: mount, the streamed resolution and the robot pose (or the recorded pose for old replays). */
function cameraSceneAt(t: number) {
  const r = replay!;
  const i = idx(times(r.camera), t);
  const rec = i >= 0 ? r.camera[i]! : r.camera[0];
  let mount: CameraMount | undefined = r.meta.cameras?.find((c) => c.name === rec?.cam) ?? r.meta.cameras?.[0];
  const width = rec?.width ?? mount?.width ?? 640;
  const height = rec?.height ?? mount?.height ?? 480;
  let robot = (() => {
    const p = poseAt(r.tracks.robot!, t);
    return p ? { x: p.x, y: p.y, yaw: p.yaw } : null;
  })();
  if (!mount && rec) {
    // replays from before cameras were recorded: a camera at the recorded pose, no roll
    const [px, py, pz, fx, fy, fz] = rec.pose as number[];
    const f = (width / 2) / Math.tan((rec.hfovDeg * Math.PI) / 360);
    const yaw = Math.atan2(fy!, fx!);
    mount = { name: rec.cam, xIn: 0, yIn: 0, zIn: pz! / 0.0254, yawDeg: 0, pitchDeg: (Math.asin(Math.max(-1, Math.min(1, fz!))) * 180) / Math.PI, rollDeg: 0, width, height, fx: f, fy: f, cx: width / 2, cy: height / 2 };
    robot = { x: px!, y: py!, yaw };
  }
  if (!mount || !robot) return null;
  const tilt = { red: 0, blue: 0 };
  for (const a of ["red", "blue"] as Alliance[]) {
    const ht = r.hiveTilt[a];
    tilt[a] = seriesAt(ht.t, ht.v, t) ?? ht.v[0] ?? 0;
  }
  const balls: Ball[] = [];
  for (const o of r.scene.objects) {
    if (o.type !== "pollen" && o.type !== "nectarRed" && o.type !== "nectarBlue") continue;
    const tr = r.tracks[o.id];
    const p = tr && poseAt(tr, t);
    if (p) balls.push({ pos: { x: p.x, y: p.y, z: p.z }, r: o.dims.r ?? 0.035, color: o.color ?? "#f2c200" });
  }
  return { scene: { mount, width, height, robot, tilt, balls, tagImages }, rec: rec && Math.abs(t - rec.t) < 0.25 ? rec : null, recIndex: i };
}

/** The camera panel at time t: the live view (or a recorded faithful frame), the detections, tags in view. */
function drawCamera(t: number): void {
  if (!replay || $("camera-panel").hidden) return;
  const canvas = $<HTMLCanvasElement>("camera-canvas");
  const info = $("camera-info");
  const at = cameraSceneAt(t);
  const ctx2 = canvas.getContext("2d")!;
  const dpr = window.devicePixelRatio || 1;
  if (!at) {
    ctx2.clearRect(0, 0, canvas.width, canvas.height);
    info.textContent = "no camera pose yet";
    return;
  }
  const { scene, rec } = at;
  const W = scene.width;
  const H = scene.height;
  canvas.style.aspectRatio = `${W} / ${H}`;
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
  }
  // the picture, at the sensor's resolution
  let frame: CameraFrame | null = null;
  if (camOff.width !== W || camOff.height !== H) {
    camOff.width = W;
    camOff.height = H;
  }
  const off = camOff.getContext("2d")!;
  const recorded = $<HTMLSelectElement>("camera-source").value === "recorded";
  let picT: number | null = null;
  if (recorded) {
    // the latest recorded picture at or before t (pictures are recorded at a lower rate, half resolution)
    let j = at.recIndex;
    while (j >= 0 && !replay.camera[j]!.image) j--;
    const pic = j >= 0 && t - replay.camera[j]!.t < 0.5 ? replay.camera[j]! : null;
    off.fillStyle = "#000";
    off.fillRect(0, 0, W, H);
    if (pic) {
      picT = pic.t;
      let img = cameraImages.get(j);
      if (!img) {
        img = new Image();
        img.onload = () => drawCamera(now);
        img.src = `data:image/png;base64,${pic.image}`;
        cameraImages.set(j, img);
      }
      if (img.complete && img.naturalWidth) off.drawImage(img, 0, 0, W, H);
    }
    frame = buildCameraFrame(scene); // for the tags in view
  } else {
    frame = buildCameraFrame(scene);
    paintCameraFrame(off, frame);
  }
  // sensor pixels -> canvas pixels
  const s0 = (w * dpr) / W;
  const k = s0 * camView.zoom;
  camView.x0 = Math.max(0, Math.min(W - W / camView.zoom, camView.x0));
  camView.y0 = Math.max(0, Math.min(H - H / camView.zoom, camView.y0));
  const sx = (u: number) => (u - camView.x0) * k;
  const sy = (v: number) => (v - camView.y0) * k;
  ctx2.setTransform(1, 0, 0, 1, 0, 0);
  ctx2.imageSmoothingEnabled = false; // show the sensor's pixels as they are
  ctx2.drawImage(camOff, camView.x0, camView.y0, W / camView.zoom, H / camView.zoom, 0, 0, canvas.width, canvas.height);
  // detections from the frame the robot code got, and the tags in view it did not decode
  const decoded = new Set((rec?.tags ?? []).map((d) => d.id));
  ctx2.font = `${Math.round(11 * dpr)}px system-ui, sans-serif`;
  const outline = (c: [number, number][], color: string, dash: number[], label: string) => {
    ctx2.strokeStyle = color;
    ctx2.lineWidth = 2 * dpr;
    ctx2.setLineDash(dash.map((d) => d * dpr));
    ctx2.beginPath();
    c.forEach(([u, v], q) => (q ? ctx2.lineTo(sx(u), sy(v)) : ctx2.moveTo(sx(u), sy(v))));
    ctx2.closePath();
    ctx2.stroke();
    ctx2.setLineDash([]);
    const lx = Math.min(...c.map(([u]) => sx(u)));
    const ly = Math.min(...c.map(([, v]) => sy(v))) - 4 * dpr;
    const tw = ctx2.measureText(label).width;
    ctx2.fillStyle = "rgba(0,0,0,0.65)";
    ctx2.fillRect(lx - 2 * dpr, ly - 11 * dpr, tw + 4 * dpr, 14 * dpr);
    ctx2.fillStyle = color;
    ctx2.fillText(label, lx, ly);
  };
  const readable = frame.tagsInView.filter(decodable);
  const missed = readable.filter((tv) => !decoded.has(tv.id));
  const edgeOn = frame.tagsInView.length - readable.length;
  if ($<HTMLInputElement>("camera-overlay").checked) {
    for (const tv of missed) outline(tv.corners, "#9c9c9c", [4, 3], `${tv.id}?`);
    for (const d of rec?.tags ?? []) {
      const c: [number, number][] = [0, 1, 2, 3].map((q) => [d.corners[2 * q]!, d.corners[2 * q + 1]!]);
      outline(c, "#0aac23", [], String(d.id));
    }
  }
  const near = rec?.tags.length ? ` · nearest ${Math.min(...rec.tags.map((d) => d.range)).toFixed(0)} in` : "";
  const smallest = readable.length ? ` · smallest ${Math.min(...readable.map((v) => v.minSidePx)).toFixed(0)} px` : "";
  info.textContent =
    `${scene.mount.name} · ${W}×${H}${camView.zoom > 1 ? ` · zoom ${camView.zoom.toFixed(1)}×` : ""} · ` +
    (replay.camera.length ? `decoded ${decoded.size}` : "not streaming") +
    ` · readable in view ${readable.length}${smallest}${edgeOn ? ` (+${edgeOn} edge-on or tiny)` : ""}${near}` +
    (picT !== null ? ` · picture ${picT.toFixed(2)} s` : recorded ? " · no picture" : "");
}

function setupCameraPanel(): void {
  const canvas = $<HTMLCanvasElement>("camera-canvas");
  const toSensor = (e: MouseEvent) => {
    const at = replay ? cameraSceneAt(now) : null;
    const W = at?.scene.width ?? 640;
    const r = canvas.getBoundingClientRect();
    const k = (r.width / W) * camView.zoom;
    return { u: camView.x0 + (e.clientX - r.left) / k, v: camView.y0 + (e.clientY - r.top) / k, k };
  };
  canvas.addEventListener(
    "wheel",
    (e) => {
      e.preventDefault();
      const { u, v } = toSensor(e);
      const z = Math.max(1, Math.min(12, camView.zoom * (e.deltaY < 0 ? 1.25 : 0.8)));
      // keep the sensor pixel under the cursor where it is
      camView.x0 = u - (u - camView.x0) * (camView.zoom / z);
      camView.y0 = v - (v - camView.y0) * (camView.zoom / z);
      camView.zoom = z;
      drawCamera(now);
    },
    { passive: false },
  );
  let drag: { x: number; y: number; x0: number; y0: number } | null = null;
  canvas.addEventListener("mousedown", (e) => (drag = { x: e.clientX, y: e.clientY, x0: camView.x0, y0: camView.y0 }));
  window.addEventListener("mouseup", () => (drag = null));
  window.addEventListener("mousemove", (e) => {
    if (!drag) return;
    const { k } = toSensor(e);
    camView.x0 = drag.x0 - (e.clientX - drag.x) / k;
    camView.y0 = drag.y0 - (e.clientY - drag.y) / k;
    drawCamera(now);
  });
  canvas.addEventListener("dblclick", () => {
    camView.zoom = 1;
    drawCamera(now);
  });
  const panel = $("camera-panel");
  const home = panel.nextElementSibling;
  $("camera-expand").onclick = () => {
    const big = !document.body.classList.contains("cam-big");
    document.body.classList.toggle("cam-big", big);
    if (big) $("camera-dock").append(panel);
    else document.querySelector("aside")!.insertBefore(panel, home);
    $("camera-dock").hidden = !big;
    $("camera-expand").textContent = big ? "⤡" : "⤢";
    draw();
  };
  $("camera-source").onchange = () => drawCamera(now);
  $("camera-overlay").onchange = () => drawCamera(now);
}
setupCameraPanel();

function renderResult(): void {
  const r = replay!.result as any;
  const meta = replay!.meta;
  const dl = $("result");
  dl.innerHTML = "";
  const row = (k: string, v: string, bad = false) => {
    const dt = document.createElement("dt");
    dt.textContent = k;
    const dd = document.createElement("dd");
    dd.textContent = v;
    dd.title = v;
    if (bad) dd.className = "bad";
    dl.append(dt, dd);
    return dd;
  };
  // which run this is (the bar shows only the start, points and time)
  if (!r) {
    // live, before the end
    row(isTeleop() ? "TELEOP" : "autonomous", meta.javaClass.split(".").pop() ?? meta.javaClass).classList.add("clip");
    row("bot", meta.robot ?? "?");
    if (meta.teleop) row(meta.teleop.mode === "practice" ? "mode" : "others", meta.teleop.mode === "practice" ? "practice (alone, no clock)" : meta.teleop.lineup || "none").classList.add("clip");
    return;
  }
  row(isTeleop() ? "TELEOP" : "autonomous", meta.javaClass.split(".").pop() ?? meta.javaClass).classList.add("clip");
  row("bot", meta.robot ?? "?");
  row("start / seed", `${String((meta.scenario as any)?.id ?? "?")} / ${meta.seed}`);
  if (meta.teleop && meta.teleop.mode !== "practice") row("others", meta.teleop.lineup || "none").classList.add("clip");
  if (meta.code) {
    const cur = runOpts?.opmodes.find((o) => o.fqn === meta.javaClass)?.version;
    const dd = row("code version", `${meta.code.version.slice(0, 8)}${cur ? (cur === meta.code.version ? " (current)" : " (older)") : ""}${meta.code.dirty ? " · uncommitted" : ""}`);
    dd.title = `${meta.code.version}${meta.code.commit ? `, commit ${meta.code.commit.slice(0, 7)}` : ""}${meta.code.dirty ? ", with uncommitted changes" : ""}`;
  }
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
  if (isPractice() && r?.teleop) {
    const tr = r.teleop;
    const end = replay?.events.find((e) => e.type === "teleop_end")?.t;
    row("mode", `practice (alone, no clock)${end !== undefined ? ` · ${mmss(end)} driven` : ""}`);
    row("our robot", `${r.shotsFired} shots, ${r.shotsInCell} in our CELL, ${tr.intakes} intakes (${tr.flowerIntakes} from FLOWERs), ${tr.flowerPlaced} into FLOWERs`).classList.add("clip");
    if (r.crashed) row("crashed", r.crashed.split("\n")[0], true);
    for (const v of r.violations ?? []) row("rule", v, true);
    return;
  }
  if (isTeleop() && r?.teleop) {
    const tr = r.teleop;
    const me = tr.alliance as "red" | "blue";
    row("result", tr.winner === "tie" ? `tie ${tr.red.total} : ${tr.blue.total}` : `${tr.winner} wins ${tr.red.total} : ${tr.blue.total}`);
    for (const a of ["red", "blue"] as const) {
      const sc = tr[a];
      row(`${a}${a === me ? " (us)" : ""}`, `TIP ${sc.tips} · CELL ${sc.cell} · FLOWER ${sc.flower}+${sc.flowerBottom} · GARDEN ${sc.garden} · PARK ${sc.park}${sc.fouls ? ` · their fouls +${sc.fouls}` : ""}`).classList.add("clip");
    }
    row("our robot", `${r.shotsFired} shots, ${r.shotsInCell} in our CELL, ${tr.intakes} intakes (${tr.flowerIntakes} from FLOWERs), ${tr.flowerPlaced} into FLOWERs, PARK ${tr.park ? "yes" : "no"}`).classList.add("clip");
    for (const p of tr.penalties ?? []) row(`${p.rule} ${p.t.toFixed(1)} s`, `${p.alliance} (${p.robot}): +${p.points} to ${p.to}${p.reason ? ` · ${p.reason}` : ""}`, true).classList.add("clip");
    for (const b of tr.robots) row(b.label, `${b.shots} shots, ${b.inCell} in CELL, ${b.flowerPlaced} into FLOWERs`).classList.add("clip");
    if (r.crashed) row("crashed", r.crashed.split("\n")[0], true);
    for (const v of r.violations ?? []) row("rule", v, true);
    return;
  }
  row("AUTO points", String(r.autoPoints));
  row("LEAVE / PARK", `${r.leave ? "yes" : "no"} / ${r.park ? "yes" : "no"}`);
  row("TIPs", r.tips ? `${r.tips} (${r.tipTimes.join(", ")} s)` : "0");
  const back = [r.shotsBouncedOut ? `${r.shotsBouncedOut} bounced back out` : "", r.shotsRimOut ? `${r.shotsRimOut} off the rim` : ""].filter(Boolean).join(", ");
  row("shots", `${r.shotsFired} fired, ${r.shotsInCell} in our CELL${back ? ` (${back})` : ""}`);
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
  teleop_end: "TELEOP over",
  endgame: "endgame (last 60 s)",
  nectar_unlocked: "NECTAR unlocked",
  nectar_entered: "NECTAR entered",
  pollen_returned: "POLLEN returned",
  flower: "into FLOWER",
  flower_full: "FLOWER full",
  outtake: "outtake",
  foul: "FOUL",
  knocked_out: "knocked out",
  opmode_end: "OpMode ended",
  crash: "CRASH",
  crossed_center: "crossed center",
  test: "test:",
  hive_contact: "touched HIVE",
};

function renderEvents(): void {
  $("events").innerHTML = "";
  appendEvents(replay!.events);
}

function appendEvents(events: Replay["events"]): void {
  const ol = $("events");
  for (const e of events) {
    if (e.t < -50) continue;
    const li = document.createElement("li");
    li.dataset.t = String(e.t);
    const extra =
      e.type === "shot" ? ` ${e.element} @ ${Number(e.speed).toFixed(1)} m/s` : e.type === "cell" || e.type === "tip" ? ` ${e.alliance}` : e.type === "crash" ? ` ${e.message}` : e.type === "test" ? ` ${e.name}` : "";
    li.innerHTML = `<span class="t">${e.t.toFixed(2)}</span><span></span>`;
    const who = typeof e.robot === "string" ? (replay!.scene.objects.find((o) => o.id === e.robot)?.label ?? e.robot) : "";
    li.lastElementChild!.textContent = (EVENT_LABEL[e.type] ?? e.type) + extra + (who ? ` · ${who}` : "");
    if (who) li.classList.add("other");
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
  /** Grid and series, drawn once per canvas size: each frame only copies it and adds the playhead. */
  bg?: HTMLCanvasElement;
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
  if (!replay) return;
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

/** A chart's grid, axis labels and series (they change only with the replay or the canvas size). */
function drawChartBackground(c: Chart, g: CanvasRenderingContext2D, dpr: number, W: number, H: number, L: number, R: number, px: (t: number) => number, py: (v: number) => number): void {
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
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
}

function drawCharts(): void {
  for (const c of charts) {
    const cv = c.canvas;
    const dpr = window.devicePixelRatio || 1;
    const r = cv.getBoundingClientRect();
    const cw = Math.round(r.width * dpr);
    const ch = Math.round(r.height * dpr);
    if (cv.width !== cw || cv.height !== ch) {
      cv.width = cw;
      cv.height = ch;
    }
    const W = r.width;
    const H = r.height;
    const L = 44;
    const R = 6;
    const T = 6;
    const B = 16;
    const px = (t: number) => L + ((t - tMin) / (tMax - tMin)) * (W - L - R);
    const py = (v: number) => T + (1 - (v - c.yMin) / (c.yMax - c.yMin)) * (H - T - B);
    if (!c.bg || c.bg.width !== cw || c.bg.height !== ch) {
      c.bg ??= document.createElement("canvas");
      c.bg.width = cw;
      c.bg.height = ch;
      drawChartBackground(c, c.bg.getContext("2d")!, dpr, W, H, L, R, px, py);
    }
    const g = cv.getContext("2d")!;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, cw, ch);
    g.drawImage(c.bg, 0, 0);
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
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
  if (live && replay) {
    if (live.follow) now = tMax;
    draw();
  } else if (playing && replay) {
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
$<HTMLSelectElement>("replay-select").onchange = (e) => void loadByName((e.target as HTMLSelectElement).value).then(updateAutosLink);
for (const id of ["opt-paths", "opt-trail", "opt-ghost", "opt-camera", "opt-overlay"]) $(id).onchange = draw;
window.addEventListener("resize", draw);
window.addEventListener("keydown", (e) => {
  if ((e.target as HTMLElement).tagName === "SELECT" || (e.target as HTMLElement).tagName === "INPUT") return;
  if (onTeleopPage) return; // the keys drive the robot there
  if (e.key === " ") {
    e.preventDefault();
    setPlaying(!playing);
  } else if (e.key === "ArrowRight") seek(now + (e.shiftKey ? 1 : 0.1));
  else if (e.key === "ArrowLeft") seek(now - (e.shiftKey ? 1 : 0.1));
});

// ------------------------------------------------------------------ 3D view controls

/** One redraw on the next frame, however many drag events come in before it (none while playing: tick draws). */
let drawQueued = false;
function requestDraw(): void {
  if (drawQueued || (playing && replay)) return;
  drawQueued = true;
  requestAnimationFrame(() => {
    drawQueued = false;
    draw();
  });
}

function setCam(yaw: number, tilt: number, save = true): void {
  cam.yaw = Math.atan2(Math.sin(yaw), Math.cos(yaw));
  cam.tilt = Math.max(0, Math.min(MAX_TILT, tilt));
  const top = cam.tilt < 1e-3 && Math.abs(cam.yaw) < 1e-3;
  $("view-top").setAttribute("aria-pressed", String(top));
  $("view-3d").setAttribute("aria-pressed", String(!top));
  if (save) localStorage.setItem("sim.view3d", JSON.stringify(cam));
  requestDraw();
}

function setupViewControls(): void {
  try {
    const v = JSON.parse(localStorage.getItem("sim.view3d") ?? "null");
    if (v && Number.isFinite(v.yaw) && Number.isFinite(v.tilt)) setCam(v.yaw, v.tilt, false);
  } catch {
    /* no saved view */
  }
  $("view-top").onclick = () => setCam(0, 0);
  // 3D: the preset, or back to it after turning the field around
  $("view-3d").onclick = () => setCam(PRESET_3D.yaw, PRESET_3D.tilt);
  // drag: sideways turns the field, up and down tilts it
  let drag: { x: number; y: number; yaw: number; tilt: number; id: number } | null = null;
  fieldCanvas.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    drag = { x: e.clientX, y: e.clientY, yaw: cam.yaw, tilt: cam.tilt, id: e.pointerId };
    fieldCanvas.setPointerCapture(e.pointerId);
    fieldCanvas.classList.add("dragging");
  });
  fieldCanvas.addEventListener("pointermove", (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const k = Math.PI / Math.max(300, fieldCanvas.clientHeight); // half a turn across the field's height
    setCam(drag.yaw - (e.clientX - drag.x) * k, drag.tilt - (e.clientY - drag.y) * k, false);
  });
  const end = (e: PointerEvent) => {
    if (!drag || e.pointerId !== drag.id) return;
    drag = null;
    fieldCanvas.classList.remove("dragging");
    localStorage.setItem("sim.view3d", JSON.stringify(cam));
  };
  fieldCanvas.addEventListener("pointerup", end);
  fieldCanvas.addEventListener("pointercancel", end);
  fieldCanvas.addEventListener("dblclick", () => setCam(0, 0));
}
setupViewControls();

document.body.addEventListener("dragover", (e) => e.preventDefault());
document.body.addEventListener("drop", (e) => {
  e.preventDefault();
  const f = e.dataTransfer?.files[0];
  if (f) loadFile(f);
});


// ------------------------------------------------------------------ run bar: pick a bot, then an auto

interface RunOptions {
  robots: { name: string; description: string }[];
  opmodes: { fqn: string; short: string; name: string; disabled: boolean; robots: string[]; defaultStart: string; ok: boolean; version: string | null }[];
  starts: { name: string; description: string; alliance: string }[];
}
let runOpts: RunOptions | null = null;
const runRobot = () => $<HTMLSelectElement>("run-robot");
const runOpMode = () => $<HTMLSelectElement>("run-opmode");
const runStart = () => $<HTMLSelectElement>("run-start");
const opLabel = (o: RunOptions["opmodes"][number]) => {
  const cls = o.short.replace(/^autonomous\./, "");
  return o.name && o.name !== cls.split(".").pop() ? `${cls}  "${o.name}"` : cls;
};

/**
 * Lists the autos written for the chosen bot (configs/opmode-robots.yaml), then the autos with no
 * bot set (they may not run on it), each as TeamCode has it now.
 */
function fillRunOpModes(want?: string | null): void {
  if (!runOpts) return;
  const robot = runRobot().value;
  const sel = runOpMode();
  const prev = want ?? localStorage.getItem(`sim.opmode.${robot}`) ?? sel.value;
  sel.innerHTML = "";
  // autos made for this bot (it is their default) before ones it can also run
  const mine = runOpts.opmodes
    .filter((o) => o.robots.includes(robot) || o.robots.length === 0)
    .sort((a, b) => Number(!a.robots.length) - Number(!b.robots.length) || Number(a.robots[0] !== robot) - Number(b.robots[0] !== robot));
  for (const o of mine) {
    const opt = new Option(opLabel(o) + (o.disabled ? " (disabled)" : "") + (o.robots.length ? "" : " (bot not set)") + (o.ok ? "" : " (does not translate)"), o.fqn);
    if (!o.robots.length) opt.title = "Not in configs/opmode-robots.yaml: it may not run on this bot";
    sel.append(opt);
  }
  if (!mine.length) sel.append(new Option(`(no Autonomous OpModes for ${robot}: add them in configs/opmode-robots.yaml)`, ""));
  sel.disabled = !mine.length;
  $<HTMLButtonElement>("run-go").disabled = !mine.length;
  const match = prev && mine.find((o) => o.fqn === prev || o.short === prev || o.fqn.endsWith("." + prev));
  sel.value = match ? match.fqn : mine[0]?.fqn ?? "";
  fillRunStarts();
}

/** Switches the bar to this bot and auto, when they are known and the bot can run the auto. */
function chooseBotAndAuto(robot?: string, fqn?: string): void {
  if (!runOpts || !robot || !runOpts.robots.some((r) => r.name === robot)) return;
  const rsel = runRobot();
  if (robot !== rsel.value) {
    rsel.value = robot;
    fillRunOpModes();
  }
  const osel = runOpMode();
  if (fqn && fqn !== osel.value && [...osel.options].some((o) => o.value === fqn)) {
    osel.value = fqn;
    fillRunStarts();
  }
}

function fillRunStarts(): void {
  if (!runOpts) return;
  const sel = runStart();
  const prev = sel.value;
  const op = runOpts.opmodes.find((o) => o.fqn === runOpMode().value);
  sel.innerHTML = "";
  sel.append(new Option(`Autonomous's default (${op?.defaultStart ?? "red-pos1"})`, ""));
  for (const s of runOpts.starts) {
    const o = new Option(s.name, s.name);
    o.title = s.description;
    sel.append(o);
  }
  sel.value = runOpts.starts.some((s) => s.name === prev) ? prev : "";
}

function setRunStatus(text: string, cls = "", title = text): void {
  const el = $("run-status");
  el.textContent = text;
  el.className = cls;
  el.title = title;
}

async function runSimulation(): Promise<void> {
  const robot = runRobot().value;
  const opmode = runOpMode().value;
  if (!robot || !opmode) return;
  const btn = $<HTMLButtonElement>("run-go");
  btn.disabled = true;
  const short = opmode.split(".").pop();
  setRunStatus(`simulating ${short} on ${robot}…`);
  try {
    const res = await fetch("/api/match/run", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ robot, opmode, start: runStart().value || undefined }) });
    const j = await res.json();
    if (!res.ok) throw new Error(j.error ?? res.statusText);
    const r = j.result;
    const yes = (b: boolean) => (b ? "yes" : "no");
    if (r.crashed) setRunStatus(`${short} on ${robot} CRASHED: ${String(r.crashed).split("\n")[0]}`, "bad", String(r.crashed));
    else setRunStatus(`${short} on ${robot}: ${r.autoPoints} AUTO pts · LEAVE ${yes(r.leave)} · PARK ${yes(r.park)} · TIPs ${r.tips} · shots in ${r.shotsInCell}/${r.shotsFired}${j.code ? ` · version ${String(j.code.version).slice(0, 8)}${j.code.dirty ? " (uncommitted)" : ""}` : ""}`, "good");
    await refreshList(j.replay);
    if (!r.crashed) setPlaying(true);
  } catch (e) {
    const msg = (e as Error).message;
    setRunStatus(`could not run ${short} on ${robot}: ${msg.split("\n")[0]}`, "bad", msg);
  } finally {
    btn.disabled = false;
    btn.blur();
  }
}

async function fetchRunOptions(): Promise<RunOptions> {
  const res = await fetch("/api/match/options");
  if (!res.ok) throw new Error(res.statusText);
  return (await res.json()) as RunOptions;
}

/** ↻: reads TeamCode's autos again (a new auto, or one whose code changed), keeping the choices. */
async function reloadAutos(): Promise<void> {
  const btn = $<HTMLButtonElement>("run-refresh");
  btn.disabled = true;
  setRunStatus("reloading the Autonomous OpModes from TeamCode…");
  try {
    runOpts = await fetchRunOptions();
    fillRunOpModes(runOpMode().value);
    await refreshList();
    const n = runOpts.opmodes.length;
    const bad = runOpts.opmodes.filter((o) => !o.ok).length;
    setRunStatus(`${n} Autonomous OpModes in TeamCode${bad ? `, ${bad} do not translate` : ""}`, bad ? "bad" : "");
  } catch (e) {
    setRunStatus(`could not reload the Autonomous OpModes: ${(e as Error).message}`, "bad");
  } finally {
    btn.disabled = false;
  }
}

async function setupRunBar(): Promise<void> {
  try {
    runOpts = await fetchRunOptions();
  } catch {
    $("run-bar").classList.add("no-server"); // opened without the server: only replays to watch
    await refreshList();
    return;
  }
  const q = new URLSearchParams(location.search);
  const rsel = runRobot();
  for (const r of runOpts.robots) {
    const o = new Option(r.name, r.name);
    o.title = r.description;
    rsel.append(o);
  }
  const names = runOpts.robots.map((r) => r.name);
  const wantRobot = [q.get("robot"), localStorage.getItem("sim.robot"), "two-shooter-bot"].find((n) => n && names.includes(n));
  rsel.value = wantRobot ?? names[0] ?? "";
  fillRunOpModes(q.get("opmode"));
  rsel.onchange = () => {
    localStorage.setItem("sim.robot", rsel.value);
    fillRunOpModes();
    refreshList(); // that bot's (first) auto's runs
  };
  runOpMode().onchange = () => {
    localStorage.setItem(`sim.opmode.${rsel.value}`, runOpMode().value);
    fillRunStarts();
    refreshList(); // that auto's runs
  };
  $<HTMLButtonElement>("run-refresh").onclick = () => void reloadAutos();
  $<HTMLFormElement>("run-bar").onsubmit = (e) => {
    e.preventDefault();
    runSimulation();
  };
  await refreshList();
  // ?robot=two-shooter-bot&opmode=SimHiveGardenTwoShooterBotAuto&run=1 (make view BOT=... AUTO=...)
  if (q.get("run") === "1") {
    q.delete("run");
    history.replaceState(null, "", q.size ? `?${q}` : location.pathname);
    await runSimulation();
  }
}

// ------------------------------------------------------------------ live (the /teleop page drives this)

const onTeleopPage = document.body.classList.contains("teleop");
/** A live match on screen: the replay grows as the match runs; follow = the cursor stays at its newest time. */
let live: { follow: boolean; chartsAt: number; flying: Set<number> } | null = null;

type LiveDelta = import("../src/sim/live.ts").LiveDelta;

/** Starts drawing a live match: an empty replay that liveAppend fills. */
function liveBegin(meta: Partial<Replay["meta"]>): void {
  const r: Replay = {
    version: 1,
    meta: { opmode: "", javaClass: "", scenario: null, seed: 1, robot: "", createdAt: "", durationS: 123, simVersion: "", environment: "teleop", ...meta },
    scene: { field: "biobuzz-2026", objects: [] },
    tracks: { robot: { t: [], p: [] } },
    hiveTilt: { red: { t: [], v: [] }, blue: { t: [], v: [] } },
    flowers: [],
    events: [],
    telemetry: [],
    log: [],
    channels: {},
    shots: [],
    score: [],
    camera: [],
    result: null,
  };
  live = { follow: true, chartsAt: 0, flying: new Set() };
  teleopPeriodS = 120;
  setReplay(r);
  tMax = tMin;
}

function liveAppend(d: LiveDelta): void {
  const r = replay;
  if (!r || !live) return;
  if (d.objects) r.scene.objects = d.objects;
  for (const [id, x] of Object.entries(d.tracks)) {
    const tr = (r.tracks[id] ??= { t: [], p: [] });
    for (const v of x.t) tr.t.push(v);
    for (const v of x.p) tr.p.push(v);
    if (x.hidden) (tr.hidden ??= []).push(...x.hidden);
  }
  // open hidden intervals: replaced on every delta
  for (const tr of Object.values(r.tracks)) if (tr.hidden?.length) tr.hidden = tr.hidden.filter(([, b]) => b < 1e9);
  for (const [id, since] of Object.entries(d.hiddenNow)) (r.tracks[id]!.hidden ??= []).push([since, 1e9]);
  for (const a of ["red", "blue"] as const) {
    r.hiveTilt[a].t.push(...d.hiveTilt[a].t);
    r.hiveTilt[a].v.push(...d.hiveTilt[a].v);
  }
  d.flowers.forEach((f, i) => {
    const g = (r.flowers![i] ??= { t: [], kinds: [] });
    g.t.push(...f.t);
    g.kinds.push(...f.kinds);
  });
  if (d.ghost) {
    if (!r.ghost || r.ghost.source !== d.ghost.source) r.ghost = { t: [], x: [], y: [], h: [], source: d.ghost.source };
    for (const k of ["t", "x", "y", "h"] as const) r.ghost[k].push(...d.ghost[k]);
  }
  // lists looked up through times() get new arrays (its cache is per array)
  if (d.events.length) {
    r.events = r.events.concat(d.events);
    appendEvents(d.events);
  }
  if (d.telemetry.length) r.telemetry = r.telemetry.concat(d.telemetry);
  if (d.score.length) r.score = r.score.concat(d.score);
  for (const [k, ch] of Object.entries(d.channels)) {
    const c = (r.channels[k] ??= { unit: ch.unit, t: [], v: [] });
    c.t = c.t.concat(ch.t);
    c.v = c.v.concat(ch.v);
  }
  r.shots.splice(d.shotsFrom, Infinity, ...d.shots);
  live.flying = new Set(d.flying);
  $("toggle-paths").hidden = r.shots.length === 0;
  teleopPeriodS = d.periodS;
  r.meta.durationS = d.endS;
  tMax = Math.max(tMax, d.t);
  const slider = $<HTMLInputElement>("slider");
  slider.max = String(tMax);
  // charts: rebuilt now and then (their background is drawn once)
  const wall = performance.now();
  if (wall - live.chartsAt > 1000) {
    live.chartsAt = wall;
    setupCharts();
  }
}

/** The match is over: show its saved replay (whole result) in place of the live one. */
async function liveFinish(name: string | null): Promise<void> {
  live = null;
  if (name) {
    const r = (await (await fetch(`/api/replays/${encodeURIComponent(name)}`)).json()) as Replay;
    const t = now;
    setReplay(r);
    loadedName = name;
    seek(Math.min(t, tMax));
  } else draw();
}

/** Called on every draw with the replay and the time shown (the /teleop page's status strip). */
let onPanel: ((r: Replay, t: number) => void) | null = null;

/** For the /teleop page (viewer/teleop.ts). */
export const viewer = {
  onPanel(f: (r: Replay, t: number) => void) {
    onPanel = f;
  },
  liveBegin,
  liveAppend,
  liveFinish,
  isLive: () => live !== null,
  setFollow(f: boolean) {
    if (live) live.follow = f;
  },
  open: async (name: string) => {
    live = null;
    await loadByName(name);
  },
  clear: () => {
    live = null;
    clearReplay();
  },
  setPlaying: (p: boolean) => setPlaying(p),
  seekBy: (dt: number) => seek(now + dt),
};

$<HTMLInputElement>("slider").addEventListener("input", () => {
  if (live) live.follow = Number($<HTMLInputElement>("slider").value) >= tMax - 0.05;
});

requestAnimationFrame(tick);
if (!onTeleopPage) setupRunBar();
