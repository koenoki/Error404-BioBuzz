/**
 * /teleop/field: the field for one TELEOP OpMode on one bot (both chosen on /teleop, viewer/teleops.ts),
 * in one of two modes:
 *   practice  our robot alone on the field, no clock or score, until the driver ends it;
 *   match     the 2:00 TELEOP, scored, with an alliance partner and opponents the simulator drives
 *             (their level and bot chosen in the bar).
 * URL: ?opmode=<fqn|variant>&robot=<bot>&mode=practice|match, or ?replay=<file> (a saved session; its
 * TELEOP, bot and mode fill the bar). Drive our robot with the keyboard or a gamepad (browser Gamepad
 * API) while the session runs live in a worker on the server (viewer/sims/teleop-api.ts). The field,
 * panels and charts are the match viewer's (app.ts), fed by a replay that grows as the session runs;
 * when it ends, its saved replay opens.
 */
import { viewer } from "./app.ts";
import { BALL_COLOR, BALL_KINDS, heldAt, heldTotal, KEY_GROUPS, keyGroup, statusAt, type LauncherStatus } from "./bot-status.ts";
import { ROBOT_RULES } from "../src/field/spec.ts";
import type { Replay } from "../src/replay/format.ts";
import type { ControlHint } from "../src/sim/starts.ts";
import { PAD_AXES, PAD_BUTTONS, PAD_FIELDS, PAD_SIZE } from "../src/sim/gamepad-input.ts";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

interface Options {
  teleops: { fqn: string; name: string; disabled: boolean; robots: string[]; variant: boolean; controls: Record<string, ControlHint> | null }[];
  robots: { name: string; description: string }[];
  starts: { name: string; description: string; alliance: string }[];
  levels: { name: string; maxPower: number; aimDeg: number; carry: number; flowers: boolean }[];
  defaultLineup: string;
}

// ------------------------------------------------------------------ keyboard → gamepad

const AX = Object.fromEntries(PAD_AXES.map((f, i) => [f, i])) as Record<(typeof PAD_AXES)[number], number>;
const BT = Object.fromEntries(PAD_BUTTONS.map((f, i) => [f, PAD_AXES.length + i])) as Record<(typeof PAD_BUTTONS)[number], number>;

/** Keys (KeyboardEvent.code) → [pad field index, value]. Sticks: W up = left_stick_y -1, as on a real gamepad. */
const KEYMAP: { keys: string[]; label: string; field: number; value: number }[] = [
  { keys: ["KeyW"], label: "left stick up (forward)", field: AX.left_stick_y, value: -1 },
  { keys: ["KeyS"], label: "left stick down (back)", field: AX.left_stick_y, value: 1 },
  { keys: ["KeyA"], label: "left stick left (strafe)", field: AX.left_stick_x, value: -1 },
  { keys: ["KeyD"], label: "left stick right (strafe)", field: AX.left_stick_x, value: 1 },
  { keys: ["ArrowLeft"], label: "right stick left (turn)", field: AX.right_stick_x, value: -1 },
  { keys: ["ArrowRight"], label: "right stick right (turn)", field: AX.right_stick_x, value: 1 },
  { keys: ["ArrowUp"], label: "right stick up", field: AX.right_stick_y, value: -1 },
  { keys: ["ArrowDown"], label: "right stick down", field: AX.right_stick_y, value: 1 },
  { keys: ["KeyQ"], label: "left bumper", field: BT.left_bumper, value: 1 },
  { keys: ["KeyE"], label: "right bumper", field: BT.right_bumper, value: 1 },
  { keys: ["KeyZ", "ShiftLeft"], label: "left trigger", field: AX.left_trigger, value: 1 },
  { keys: ["KeyC", "Space"], label: "right trigger", field: AX.right_trigger, value: 1 },
  { keys: ["KeyK"], label: "A", field: BT.a, value: 1 },
  { keys: ["KeyL"], label: "B", field: BT.b, value: 1 },
  { keys: ["KeyJ"], label: "X", field: BT.x, value: 1 },
  { keys: ["KeyI"], label: "Y", field: BT.y, value: 1 },
  { keys: ["KeyT"], label: "dpad up", field: BT.dpad_up, value: 1 },
  { keys: ["KeyG"], label: "dpad down", field: BT.dpad_down, value: 1 },
  { keys: ["KeyF"], label: "dpad left", field: BT.dpad_left, value: 1 },
  { keys: ["KeyH"], label: "dpad right", field: BT.dpad_right, value: 1 },
  { keys: ["Enter"], label: "start", field: BT.start, value: 1 },
  { keys: ["Backspace"], label: "back", field: BT.back, value: 1 },
  { keys: ["KeyV"], label: "left stick button", field: BT.left_stick_button, value: 1 },
  { keys: ["KeyN"], label: "right stick button", field: BT.right_stick_button, value: 1 },
];
const ACTIONS: { key: string; label: string }[] = [
  { key: "KeyR", label: "enter a NECTAR (NECTAR: manual)" },
  { key: "KeyP", label: "pause / go on" },
  { key: "Escape", label: "end now" },
];
const keyName = (c: string) => c.replace(/^Key/, "").replace(/^Arrow/, "").replace("ShiftLeft", "Shift").replace("Left", "←").replace("Right", "→").replace("Up", "↑").replace("Down", "↓").replace("Escape", "Esc");

const down = new Set<string>();
const MAPPED = new Set([...KEYMAP.flatMap((k) => k.keys), ...ACTIONS.map((a) => a.key)]);

function keyboardPad(): number[] {
  const s = new Array(PAD_SIZE).fill(0);
  for (const k of KEYMAP) if (k.keys.some((c) => down.has(c))) s[k.field] = Math.max(-1, Math.min(1, s[k.field] + k.value));
  return s;
}

/** Browser Gamepad API (standard mapping) → pad state. */
function browserPad(g: Gamepad): number[] {
  const s = new Array(PAD_SIZE).fill(0);
  const dz = (v: number) => (Math.abs(v) < 0.06 ? 0 : v);
  s[AX.left_stick_x] = dz(g.axes[0] ?? 0);
  s[AX.left_stick_y] = dz(g.axes[1] ?? 0);
  s[AX.right_stick_x] = dz(g.axes[2] ?? 0);
  s[AX.right_stick_y] = dz(g.axes[3] ?? 0);
  const b = (i: number) => g.buttons[i]?.value ?? 0;
  s[AX.left_trigger] = b(6);
  s[AX.right_trigger] = b(7);
  const order: [keyof typeof BT, number][] = [["a", 0], ["b", 1], ["x", 2], ["y", 3], ["left_bumper", 4], ["right_bumper", 5], ["back", 8], ["start", 9], ["left_stick_button", 10], ["right_stick_button", 11], ["dpad_up", 12], ["dpad_down", 13], ["dpad_left", 14], ["dpad_right", 15], ["guide", 16]];
  for (const [f, i] of order) s[BT[f]] = b(i) > 0.5 ? 1 : 0;
  return s;
}

/** Keyboard and a controller on the same pad: the larger stick/trigger value, either's buttons. */
function merge(a: number[], b: number[]): number[] {
  return a.map((v, i) => (Math.abs(b[i]!) > Math.abs(v) ? b[i]! : v));
}

// ------------------------------------------------------------------ what the robot is doing (status strip)

/** The chosen TELEOP's controls (configs/teleop-controls.yaml), or {} when it is not listed. */
const controls = (): Record<string, ControlHint> => opts?.teleops.find((x) => teleopValue(x) === pick.opmode || x.fqn === pick.opmode)?.controls ?? {};
const padIndex = (f: string): number => (AX as Record<string, number>)[f] ?? (BT as Record<string, number>)[f] ?? -1;

const actionLabel = (a: string): string =>
  a === "intakeIn" ? "intake in" : a === "intakeOut" ? "intake out" : a === "rampDown" ? "FLOWER ramp down" : a === "rampUp" ? "FLOWER ramp up" : `shoot ${a.replace("launch.", "").toUpperCase()}`;

/** For the key table: what a pad field does in this TELEOP, e.g. "intake in (on/off)". */
function whatItDoes(field: number): string {
  return Object.entries(controls())
    .filter(([, c]) => c.inputs.some((f) => padIndex(f) === field))
    .map(([a, c]) => `${actionLabel(a)}${c.how === "toggle" ? " (on/off)" : c.how === "hold" ? " (hold)" : ""}`)
    .join(", ");
}

/** The key hint of an action: "press E to start", "press E again to stop", "hold C"; "" when unknown. */
function hint(action: string, verb: string, on = false): string {
  const c = controls()[action];
  if (!c) return "";
  const keys = c.inputs.map((f) => KEYMAP.find((k) => k.field === padIndex(f))?.keys[0]).filter((k): k is string => !!k);
  const title = c.inputs.map((f) => f.replaceAll("_", " ")).join(" or ");
  const kbd = `<span title="gamepad: ${title}">${keys.map((k) => `<kbd>${keyName(k)}</kbd>`).join(" or ")}</span>`;
  if (c.how === "hold") return on ? `let go of ${kbd} to stop` : `hold ${kbd} ${verb}`;
  if (c.how === "toggle" && on) return `on until you press ${kbd} again`;
  return `press ${kbd} ${verb}`;
}

function launcherTile(l: LauncherStatus, ballsLeft: number): string {
  const act = `launch.${l.name}`;
  const pct = Math.min(100, Math.round(l.frac * 100));
  const [cls, word] =
    l.state === "off" ? ["off", "OFF"]
    : l.state === "slowing" ? ["off", "SLOWING"]
    : l.state === "reverse" ? ["warn", "REVERSE"]
    : l.state === "spinning" ? ["wait", `SPIN-UP ${pct}%`]
    : l.state === "ready" ? ["on", "READY"]
    : ballsLeft ? ["on", "SHOOTING"] : ["wait", "EMPTY"];
  const on = l.state !== "off" && l.state !== "slowing";
  const title = `flywheel ${Math.round(l.tps)} of ${Math.round(l.targetTps)} ticks/s, gate ${l.state === "firing" ? "open" : "closed"}`;
  return tile(cls, `${l.name.toUpperCase()} shooter`, word, hint(act, "to shoot", on), title, `<span class="bar"><i style="width:${on ? pct : 0}%"></i></span>`);
}

function tile(cls: string, name: string, word: string, how: string, title = "", extra = ""): string {
  return `<div class="tile ${cls}"${title ? ` title="${title}"` : ""}><span class="name">${name}</span><strong><i class="lamp"></i>${word}</strong>${extra}<span class="how">${how}</span></div>`;
}

let statusHtml = "";
/** Our robot now: elements held, intake, launchers, FLOWER ramp and drive, each with its key. */
function renderStatus(r: Replay, t: number): void {
  const robot = r.scene.objects.find((o) => o.id === "robot");
  const st = statusAt(r, robot, t);
  const held = heldAt(r, t);
  const el = $("bot-status");
  el.hidden = !st || !held;
  if (!st || !held) return;
  const n = heldTotal(held);
  const over = n > ROBOT_RULES.controlLimit;
  const balls = BALL_KINDS.flatMap((k) => new Array<string>(held[k]).fill(`<i style="background:${BALL_COLOR[k]}"></i>`)).join("");
  const nectar = held.nectarRed + held.nectarBlue;
  const html = [
    tile(`balls ${over ? "warn" : ""}`, "Balls in the robot", `${n}<small> of ${robot!.mechanisms!.capacity}</small>`, over ? `over ${ROBOT_RULES.controlLimit}: G407 risk` : `${held.pollen} POLLEN, ${nectar} NECTAR`, `Holds ${held.pollen} POLLEN and ${nectar} NECTAR. Controlling more than ${ROBOT_RULES.controlLimit} can be a G407 foul.`, `<span class="held">${balls}</span>`),
    st.intake === null ? ""
    : st.intake === "in" ? tile("on", "Intake", "IN", hint("intakeIn", "to start", true))
    : st.intake === "out" ? tile("warn", "Intake", "OUT", hint("intakeOut", "to push out", true))
    : tile("off", "Intake", "OFF", [hint("intakeIn", "in"), hint("intakeOut", "out")].filter(Boolean).join(", ")),
    ...st.launchers.map((l) => launcherTile(l, robot!.mechanisms!.launchers.find((x) => x.name === l.name)!.element === "pollen" ? held.pollen : nectar)),
    st.ramp === null ? "" : st.ramp === "down" ? tile("ramp", "FLOWER ramp", "DOWN", hint("rampUp", "to raise")) : tile("off", "FLOWER ramp", "UP", hint("rampDown", "to lower")),
    tile(st.drive.some((v) => Math.abs(v) > 0.05) ? "on" : "off", "Drive motors", `<span class="wheels">${st.drive.map((v) => `<b>${Math.abs(v) <= 0.05 ? "0" : `${v > 0 ? "↑" : "↓"}${Math.round(Math.abs(v) * 100)}`}</b>`).join("")}</span>`, "", "Power of each wheel motor in %, ↑ forward, ↓ backward, as seen from above with the front up"),
  ].join("");
  if (html !== statusHtml) el.innerHTML = statusHtml = html;
}

function keyRow(keys: string[], label: string, does = ""): HTMLTableRowElement {
  const tr = document.createElement("tr");
  tr.dataset.keys = keys.join(" ");
  tr.innerHTML = `<td>${keys.map((c) => `<kbd>${keyName(c)}</kbd>`).join(" ")}</td><td></td>`;
  tr.lastElementChild!.textContent = label;
  if (does) {
    const b = document.createElement("b");
    b.textContent = does;
    tr.lastElementChild!.append(b);
  }
  return tr;
}

/** The key table: driving, intake and shooting, then the other keys folded away. */
function renderKeys(): void {
  const el = $("keys");
  el.innerHTML = "";
  const c = controls();
  const placed = KEYMAP.map((k) => ({ k, ...keyGroup(PAD_FIELDS[k.field]!, c) }));
  const listed = Object.keys(c).length > 0;
  for (const { group, title } of KEY_GROUPS) {
    const rows = placed.filter((p) => p.group === group).sort((a, b) => a.order - b.order).map(({ k }) => keyRow(k.keys, k.label, whatItDoes(k.field)));
    if (group === "other") rows.push(...ACTIONS.map((a) => keyRow([a.key], a.label)));
    if (!rows.length) continue;
    const box = document.createElement(group === "other" ? "details" : "section");
    // a TELEOP without key hints has its buttons here: show them
    if (box instanceof HTMLDetailsElement) box.open = !listed;
    const head = document.createElement(group === "other" ? "summary" : "h4");
    head.textContent = title;
    const table = document.createElement("table");
    table.className = "keys";
    table.append(...rows);
    box.append(head, table);
    el.append(box);
  }
}

function showKeys(): void {
  for (const tr of $("keys").querySelectorAll<HTMLElement>("tr[data-keys]")) tr.classList.toggle("on", tr.dataset.keys!.split(" ").some((c) => down.has(c)));
}

// ------------------------------------------------------------------ the session

let ws: WebSocket | null = null;
let running = false;
let paused = false;
const sent: [string, string] = ["", ""];

function setStatus(text: string, cls = "", title = text): void {
  const s = $("run-status");
  s.textContent = text;
  s.className = cls;
  s.title = title;
}

function sendPads(): void {
  if (!ws || ws.readyState !== WebSocket.OPEN || !running) return;
  const kbd = Number($<HTMLSelectElement>("kbd-pad").value) as 1 | 2;
  const pads = [new Array(PAD_SIZE).fill(0), new Array(PAD_SIZE).fill(0)];
  pads[kbd - 1] = keyboardPad();
  const ctrls = (navigator.getGamepads?.() ?? []).filter((g): g is Gamepad => !!g && g.connected);
  ctrls.slice(0, 2).forEach((g, i) => (pads[i] = merge(pads[i]!, browserPad(g))));
  $("pad-status").textContent = ctrls.length ? `· ${ctrls.length} controller${ctrls.length > 1 ? "s" : ""}` : "";
  pads.forEach((s, i) => {
    const key = s.map((v) => v.toFixed(3)).join(",");
    if (key === sent[i]) return;
    sent[i] = key;
    ws!.send(JSON.stringify({ type: "pad", pad: i + 1, s }));
  });
}

function frame(): void {
  sendPads();
  requestAnimationFrame(frame);
}

function setRunning(on: boolean): void {
  running = on;
  paused = false;
  for (const el of document.querySelectorAll<HTMLSelectElement | HTMLInputElement | HTMLButtonElement>("#tele-bar select, #tele-bar input, .mode-pick button")) el.disabled = on;
  $<HTMLButtonElement>("tele-go").hidden = on;
  $<HTMLButtonElement>("tele-pause").hidden = !on;
  $<HTMLButtonElement>("tele-end").hidden = !on;
  $("tele-pause").textContent = "❚❚ Pause";
  $("drive-hint").hidden = on;
  sent[0] = sent[1] = "";
}

// ------------------------------------------------------------------ what is driven, and how

type Mode = "practice" | "match";
/** The TELEOP (fqn, or a variant's name), our bot and the mode: from the URL or a saved session. */
const pick = { opmode: "", robot: "", mode: "match" as Mode };

function setMode(m: Mode): void {
  pick.mode = m;
  document.body.classList.toggle("practice", m === "practice");
  for (const b of document.querySelectorAll<HTMLButtonElement>(".mode-pick button")) b.setAttribute("aria-pressed", String(b.dataset.mode === m));
  $("tele-go").textContent = m === "practice" ? "▶ Start practice" : "▶ Start match";
}

function showPick(): void {
  const t = opts?.teleops.find((x) => teleopValue(x) === pick.opmode || x.fqn === pick.opmode);
  $("tele-name").textContent = t?.name ?? pick.opmode.split(".").pop() ?? "–";
  $("tele-name").title = t?.fqn ?? pick.opmode;
  $("tele-robot-name").textContent = pick.robot || "–";
  $<HTMLAnchorElement>("tele-back").href = `/teleop${pick.robot ? `?robot=${encodeURIComponent(pick.robot)}` : ""}`;
  document.title = `BIOBUZZ sim TELEOP ${t?.name ?? ""}`.trim();
}

/** Keeps the URL on the chosen TELEOP, bot and mode (a reload or a shared link opens the same). */
function syncUrl(): void {
  if (!pick.opmode) return;
  history.replaceState(null, "", `/teleop/field?${new URLSearchParams({ opmode: pick.opmode, robot: pick.robot, mode: pick.mode })}`);
}

function lineup(): string {
  const parts: string[] = [];
  const add = (role: string, lvl: string, bot: string) => {
    const l = $<HTMLSelectElement>(lvl).value;
    if (l !== "none") parts.push(`${role}:${l}:${$<HTMLSelectElement>(bot).value}`);
  };
  add("partner", "tele-partner", "tele-partner-bot");
  add("opponent", "tele-opp1", "tele-opp1-bot");
  add("opponent", "tele-opp2", "tele-opp2-bot");
  return parts.join(",") || "none";
}

function start(): void {
  if (running) return;
  const cfg = {
    opmode: pick.opmode,
    mode: pick.mode,
    robot: pick.robot,
    start: $<HTMLSelectElement>("tele-start").value,
    lineup: pick.mode === "practice" ? "none" : lineup(),
    seed: Math.max(1, Math.round(Number($<HTMLInputElement>("tele-seed").value) || 1)),
    nectarEntry: $<HTMLSelectElement>("tele-nectar").value,
  };
  if (!cfg.opmode) return setStatus("no TELEOP chosen: pick one on the TELEOP page", "bad");
  saveChoices();
  (document.activeElement as HTMLElement | null)?.blur();
  ws?.close();
  const sock = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/api/teleop/live`);
  ws = sock;
  setRunning(true);
  setStatus("translating the TELEOP and starting… (the first match after the viewer starts takes several seconds)");
  sock.onopen = () => sock.send(JSON.stringify({ type: "start", cfg }));
  sock.onmessage = (ev) => {
    const m = JSON.parse(ev.data);
    if (m.type === "ready") {
      viewer.liveBegin({ opmode: m.opmode.split(".").pop(), javaClass: m.opmode, robot: m.robot, seed: cfg.seed, scenario: { id: `teleop-${m.start}-s${cfg.seed}` }, teleop: { mode: m.mode, lineup: m.lineup, nectarEntry: cfg.nectarEntry as "auto" | "manual" } });
      setStatus(m.mode === "practice" ? `practice: ${m.opmode.split(".").pop()} on ${m.robot}, alone on the field (Esc ends it)` : `live: ${m.opmode.split(".").pop()} on ${m.robot}, ${m.alliance} alliance`, "good");
    } else if (m.type === "delta") viewer.liveAppend(m.delta);
    else if (m.type === "done") {
      setRunning(false);
      setStatus(`saved ${m.replay} · re-run it against changed code: bun sim teleop run ${cfg.opmode.split(".").pop()} --mode ${cfg.mode} --inputs runs/${m.replay}`, "good");
      void viewer.liveFinish(m.replay).then(() => refreshPast(m.replay));
      sock.close();
    } else if (m.type === "error") {
      setRunning(false);
      setStatus(m.message.split("\n")[0], "bad", m.message);
      void viewer.liveFinish(null);
      sock.close();
    }
  };
  sock.onclose = () => {
    if (ws === sock && running) {
      setRunning(false);
      setStatus("connection to the server lost", "bad");
      void viewer.liveFinish(null);
    }
  };
}

const send = (m: object) => ws?.readyState === WebSocket.OPEN && ws.send(JSON.stringify(m));

function togglePause(): void {
  if (!running) return;
  paused = !paused;
  send({ type: "pause", on: paused });
  $("tele-pause").textContent = paused ? "▶ Go on" : "❚❚ Pause";
  setStatus(paused ? "paused" : "live", paused ? "" : "good");
}

window.addEventListener("keydown", (e) => {
  if (!running) return;
  if (!MAPPED.has(e.code)) return;
  e.preventDefault();
  if (e.repeat) return;
  if (e.code === "KeyP") return togglePause();
  if (e.code === "Escape") return void send({ type: "end" });
  if (e.code === "KeyR") return void send({ type: "nectar" });
  down.add(e.code);
  showKeys();
});
window.addEventListener("keyup", (e) => {
  if (down.delete(e.code)) showKeys();
});
window.addEventListener("blur", () => {
  down.clear();
  showKeys();
});
window.addEventListener("beforeunload", () => ws?.close());

// ------------------------------------------------------------------ the settings bar

let opts: Options | null = null;
const sel = (id: string) => $<HTMLSelectElement>(id);
const teleopValue = (t: Options["teleops"][number]) => (t.variant ? t.name.replace(/ \(variant\)$/, "") : t.fqn);

function saveChoices(): void {
  const ids = ["tele-start", "tele-partner", "tele-partner-bot", "tele-opp1", "tele-opp1-bot", "tele-opp2", "tele-opp2-bot", "tele-nectar", "tele-seed", "kbd-pad"];
  localStorage.setItem("sim.teleop", JSON.stringify(Object.fromEntries(ids.map((id) => [id, ($(id) as HTMLInputElement).value]))));
  const prev = JSON.parse(localStorage.getItem("sim.teleop") ?? "{}") as Record<string, string>;
  localStorage.setItem("sim.teleop", JSON.stringify({ ...prev, "tele-robot": pick.robot }));
}

/** The mode of each session in the Past list: choosing one switches the bar to its mode. */
const pastModes = new Map<string, Mode>();

async function refreshPast(select?: string): Promise<void> {
  const s = sel("replay-select");
  let list: { name: string; meta: { environment?: string; opmode: string; javaClass: string; robot: string; teleop?: { mode?: Mode; lineup: string } }; result: any }[] = [];
  try {
    list = await (await fetch("/api/replays")).json();
  } catch {
    /* no server */
  }
  s.innerHTML = "";
  s.append(new Option("—", ""));
  pastModes.clear();
  const short = pick.opmode.split(".").pop();
  const mine = (x: (typeof list)[number]) => x.meta?.environment === "teleop" && (x.meta.javaClass === pick.opmode || x.meta.javaClass.split(".").pop() === short || x.name === select);
  for (const r of list.filter(mine)) {
    const tr = r.result?.teleop;
    const when = r.name.slice(0, 16).replace("T", " ");
    const practice = r.meta.teleop?.mode === "practice";
    pastModes.set(r.name, practice ? "practice" : "match");
    const o = new Option(`${when} ${r.meta.robot} · ${practice ? "practice" : tr ? `match ${tr.red.total}:${tr.blue.total}` : "match"}`, r.name);
    o.title = `${r.name}\n${r.meta.opmode} on ${r.meta.robot}${practice ? ", practice" : `, others: ${r.meta.teleop?.lineup ?? "?"}`}`;
    s.append(o);
  }
  if (select) s.value = select;
}

async function setup(): Promise<void> {
  renderKeys();
  requestAnimationFrame(frame);
  try {
    opts = (await (await fetch("/api/teleop/options")).json()) as Options;
  } catch {
    setStatus("no server: start it with bun sim view", "bad");
    return;
  }
  const saved = JSON.parse(localStorage.getItem("sim.teleop") ?? "{}") as Record<string, string>;
  for (const r of opts.robots) for (const id of ["tele-partner-bot", "tele-opp1-bot", "tele-opp2-bot"]) sel(id).append(new Option(r.name, r.name));
  for (const st of opts.starts) {
    const o = new Option(st.name, st.name);
    o.title = st.description;
    sel("tele-start").append(o);
  }
  for (const id of ["tele-partner", "tele-opp1", "tele-opp2"]) {
    sel(id).append(new Option("none", "none"));
    for (const l of opts.levels) {
      const o = new Option(l.name, l.name);
      o.title = `top speed ${Math.round(l.maxPower * 100)} %, aim ±${l.aimDeg} deg, shoots ${l.carry} at a time${l.flowers ? ", NECTAR into FLOWERs in the endgame" : ""}`;
      sel(id).append(o);
    }
  }
  // the default lineup (partner:medium,opponent:medium,opponent:medium), unless chosen before
  const def = opts.defaultLineup.split(",").map((p) => p.split(":"));
  sel("tele-partner").value = def.find((p) => p[0] === "partner")?.[1] ?? "none";
  const opp = def.filter((p) => p[0] === "opponent");
  sel("tele-opp1").value = opp[0]?.[1] ?? "none";
  sel("tele-opp2").value = opp[1]?.[1] ?? "none";
  for (const id of ["tele-partner-bot", "tele-opp1-bot", "tele-opp2-bot"]) sel(id).value = "practice-bot";
  sel("tele-start").value = "red-pos1";
  for (const [id, v] of Object.entries(saved)) {
    const el = document.getElementById(id) as HTMLSelectElement | HTMLInputElement | null;
    if (el && (el.tagName === "INPUT" || [...(el as HTMLSelectElement).options].some((o) => o.value === v))) el.value = v;
  }
  // what to drive: the URL's TELEOP, bot and mode, or a saved session's
  const q = new URLSearchParams(location.search);
  const replayName = q.get("replay");
  let shown: { meta: { javaClass: string; variant?: string; robot: string; teleop?: { mode?: Mode } } } | null = null;
  if (replayName) {
    try {
      shown = await (await fetch(`/api/replays/${encodeURIComponent(replayName)}`)).json();
    } catch {
      /* opened below, which reports it */
    }
  }
  pick.opmode = q.get("opmode") ?? shown?.meta.variant ?? shown?.meta.javaClass ?? "";
  if (!pick.opmode) return location.replace("/teleop");
  const t = opts.teleops.find((x) => teleopValue(x) === pick.opmode || x.fqn === pick.opmode);
  pick.robot = q.get("robot") ?? shown?.meta.robot ?? t?.robots[0] ?? saved["tele-robot"] ?? opts.robots[0]?.name ?? "";
  const m = q.get("mode") ?? shown?.meta.teleop?.mode ?? (shown ? "match" : "practice");
  setMode(m === "match" ? "match" : "practice");
  showPick();
  renderKeys(); // again, now with what the keys do in this TELEOP
  viewer.onPanel(renderStatus);
  for (const b of document.querySelectorAll<HTMLButtonElement>(".mode-pick button"))
    b.onclick = () => {
      if (running) return;
      setMode(b.dataset.mode as Mode);
      syncUrl();
    };
  $<HTMLFormElement>("tele-bar").onsubmit = (e) => {
    e.preventDefault();
    start();
  };
  $("tele-pause").onclick = () => togglePause();
  $("tele-end").onclick = () => send({ type: "end" });
  await refreshPast(replayName ?? undefined);
  // app.ts opens the chosen session; the bar follows its mode (the field shows what it shows)
  sel("replay-select").addEventListener("change", () => {
    const m = pastModes.get(sel("replay-select").value);
    if (m && !running) setMode(m);
  });
  if (replayName) await viewer.open(replayName);
}

void setup();
