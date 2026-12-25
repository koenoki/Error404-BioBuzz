/**
 * /teleop: TELEOP practice. Pick a TELEOP OpMode, our bot, its start and the other robots (an
 * alliance partner and opponents the simulator drives, at a skill level), then drive our robot
 * with the keyboard or a gamepad (browser Gamepad API) while the match runs live in a worker on
 * the server (viewer/sims/teleop-api.ts). The field, panels and charts are the match viewer's
 * (app.ts), fed by a replay that grows as the match runs; when it ends, its saved replay opens.
 */
import { viewer } from "./app.ts";
import { PAD_AXES, PAD_BUTTONS, PAD_SIZE } from "../src/sim/gamepad-input.ts";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

interface Options {
  teleops: { fqn: string; name: string; disabled: boolean; robots: string[]; variant: boolean }[];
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
  { key: "Escape", label: "end the match now" },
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

function renderKeys(): void {
  const t = $("keys");
  t.innerHTML = "";
  for (const k of KEYMAP) {
    const tr = document.createElement("tr");
    tr.dataset.keys = k.keys.join(" ");
    tr.innerHTML = `<td>${k.keys.map((c) => `<kbd>${keyName(c)}</kbd>`).join(" ")}</td><td></td>`;
    tr.lastElementChild!.textContent = k.label;
    t.append(tr);
  }
  for (const a of ACTIONS) {
    const tr = document.createElement("tr");
    tr.dataset.keys = a.key;
    tr.innerHTML = `<td><kbd>${keyName(a.key)}</kbd></td><td></td>`;
    tr.lastElementChild!.textContent = a.label;
    t.append(tr);
  }
}

function showKeys(): void {
  for (const tr of $("keys").children) (tr as HTMLElement).classList.toggle("on", ((tr as HTMLElement).dataset.keys ?? "").split(" ").some((c) => down.has(c)));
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
  for (const el of document.querySelectorAll<HTMLSelectElement | HTMLInputElement>("#tele-bar select, #tele-bar input")) el.disabled = on;
  $<HTMLButtonElement>("tele-go").hidden = on;
  $<HTMLButtonElement>("tele-pause").hidden = !on;
  $<HTMLButtonElement>("tele-end").hidden = !on;
  $("tele-pause").textContent = "❚❚ Pause";
  $("drive-hint").hidden = on;
  sent[0] = sent[1] = "";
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
    opmode: $<HTMLSelectElement>("tele-opmode").value,
    robot: $<HTMLSelectElement>("tele-robot").value,
    start: $<HTMLSelectElement>("tele-start").value,
    lineup: lineup(),
    seed: Math.max(1, Math.round(Number($<HTMLInputElement>("tele-seed").value) || 1)),
    nectarEntry: $<HTMLSelectElement>("tele-nectar").value,
  };
  if (!cfg.opmode) return setStatus("no TELEOP OpMode for this bot", "bad");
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
      viewer.liveBegin({ opmode: m.opmode.split(".").pop(), javaClass: m.opmode, robot: m.robot, seed: cfg.seed, scenario: { id: `teleop-${m.start}-s${cfg.seed}` }, teleop: { lineup: m.lineup, nectarEntry: cfg.nectarEntry as "auto" | "manual" } });
      setStatus(`live: ${m.opmode.split(".").pop()} on ${m.robot}, ${m.alliance} alliance`, "good");
    } else if (m.type === "delta") viewer.liveAppend(m.delta);
    else if (m.type === "done") {
      setRunning(false);
      setStatus(`saved ${m.replay} · re-run it against changed code: bun sim teleop run ${cfg.opmode.split(".").pop()} --inputs runs/${m.replay}`, "good");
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

function fillOpModes(): void {
  const bot = sel("tele-robot").value;
  const s = sel("tele-opmode");
  const prev = localStorage.getItem(`sim.teleop.${bot}`) ?? s.value;
  s.innerHTML = "";
  const mine = opts!.teleops.filter((t) => t.robots.includes(bot));
  const rest = opts!.teleops.filter((t) => !t.robots.includes(bot));
  const add = (parent: HTMLElement, t: Options["teleops"][number]) => {
    const o = new Option(`${t.name}${t.disabled ? " (@Disabled)" : ""}`, t.variant ? t.name.replace(/ \(variant\)$/, "") : t.fqn);
    o.title = t.fqn;
    parent.append(o);
  };
  mine.forEach((t) => add(s, t));
  if (rest.length) {
    const g = document.createElement("optgroup");
    g.label = "written for other bots (may not find their hardware)";
    rest.forEach((t) => add(g, t));
    s.append(g);
  }
  if ([...s.options].some((o) => o.value === prev)) s.value = prev;
}

function saveChoices(): void {
  const ids = ["tele-robot", "tele-start", "tele-partner", "tele-partner-bot", "tele-opp1", "tele-opp1-bot", "tele-opp2", "tele-opp2-bot", "tele-nectar", "tele-seed", "kbd-pad"];
  localStorage.setItem("sim.teleop", JSON.stringify(Object.fromEntries(ids.map((id) => [id, ($(id) as HTMLInputElement).value]))));
  localStorage.setItem(`sim.teleop.${sel("tele-robot").value}`, sel("tele-opmode").value);
}

async function refreshPast(select?: string): Promise<void> {
  const s = sel("replay-select");
  let list: { name: string; meta: { environment?: string; opmode: string; robot: string; teleop?: { lineup: string } }; result: any }[] = [];
  try {
    list = await (await fetch("/api/replays")).json();
  } catch {
    /* no server */
  }
  s.innerHTML = "";
  s.append(new Option("—", ""));
  for (const r of list.filter((x) => x.meta?.environment === "teleop")) {
    const tr = r.result?.teleop;
    const when = r.name.slice(0, 16).replace("T", " ");
    const o = new Option(`${when} ${r.meta.opmode} · ${tr ? `${tr.red.total}:${tr.blue.total}` : "?"}`, r.name);
    o.title = `${r.name}\n${r.meta.robot}, others: ${r.meta.teleop?.lineup ?? "?"}`;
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
  for (const r of opts.robots) {
    const o = new Option(r.name, r.name);
    o.title = r.description;
    sel("tele-robot").append(o);
    for (const id of ["tele-partner-bot", "tele-opp1-bot", "tele-opp2-bot"]) sel(id).append(new Option(r.name, r.name));
  }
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
  const pick = opts.teleops.find((t) => !t.disabled && t.robots.length);
  sel("tele-robot").value = pick?.robots[0] ?? opts.robots[0]?.name ?? "";
  sel("tele-start").value = "red-pos1";
  for (const [id, v] of Object.entries(saved)) {
    const el = document.getElementById(id) as HTMLSelectElement | HTMLInputElement | null;
    if (el && (el.tagName === "INPUT" || [...(el as HTMLSelectElement).options].some((o) => o.value === v))) el.value = v;
  }
  fillOpModes();
  sel("tele-robot").onchange = () => fillOpModes();
  $<HTMLFormElement>("tele-bar").onsubmit = (e) => {
    e.preventDefault();
    start();
  };
  $("tele-pause").onclick = () => togglePause();
  $("tele-end").onclick = () => send({ type: "end" });
  await refreshPast();
  const q = new URLSearchParams(location.search).get("replay");
  if (q) {
    sel("replay-select").value = q;
    await viewer.open(q);
  }
}

void setup();
