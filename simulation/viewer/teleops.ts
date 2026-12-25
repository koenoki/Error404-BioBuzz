/**
 * TELEOP page (/teleop): the TELEOP OpModes, for the chosen bot first, each opening the field page
 * (/teleop/field?opmode=&robot=&mode=practice|match) in one of the two modes, and the recent saved
 * sessions (click one to watch it on the field page). API: /api/teleop/options, /api/replays.
 */
export {};

interface TeleOp {
  fqn: string;
  name: string;
  disabled: boolean;
  robots: string[];
  variant: boolean;
}
interface Options {
  teleops: TeleOp[];
  robots: { name: string; description: string }[];
}
interface Session {
  name: string;
  mtime: number;
  meta: { environment?: string; opmode: string; javaClass: string; robot: string; seed: number; scenario?: { id?: string }; teleop?: { mode?: "match" | "practice"; lineup: string } };
  result: { teleop?: { red: { total: number }; blue: { total: number }; alliance: string; winner: string }; shotsFired?: number; shotsInCell?: number } | null;
}

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
const when = (ms: number) => new Date(ms).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });

// links from before this page listed the TELEOPs (/teleop?replay=...) belong to the field page
if (new URLSearchParams(location.search).has("replay")) location.replace(`/teleop/field${location.search}`);

/** The value the field page and the API take for a TELEOP: a variant by its name, else its class. */
export const teleopValue = (t: TeleOp) => (t.variant ? t.name.replace(/ \(variant\)$/, "") : t.fqn);
const modeOf = (s: Session) => s.meta.teleop?.mode ?? "match";

let opts: Options = { teleops: [], robots: [] };
let sessions: Session[] = [];

function fieldHref(t: TeleOp, mode: "practice" | "match", robot: string): string {
  return `/teleop/field?${new URLSearchParams({ opmode: teleopValue(t), robot, mode })}`;
}

function sessionsOf(t: TeleOp): Session[] {
  const short = t.fqn.split(".").pop()!;
  return sessions.filter((s) => s.meta.javaClass === t.fqn || s.meta.javaClass.split(".").pop() === short);
}

function renderTeleops(): void {
  const robot = $<HTMLSelectElement>("robot").value;
  const mine = opts.teleops.filter((t) => t.robots.includes(robot));
  const rest = opts.teleops.filter((t) => !t.robots.includes(robot));
  const row = (t: TeleOp) => {
    const ss = sessionsOf(t);
    const np = ss.filter((s) => modeOf(s) === "practice").length;
    const last = ss[0];
    return `<tr class="${t.disabled ? "disabled" : ""}">
      <td class="l"><strong>${esc(t.name)}</strong>${t.disabled ? ` <span class="badge" title="@Disabled in TeamCode: not on the Driver Station, but it can be driven here">@Disabled</span>` : ""}${t.variant ? ` <span class="badge">variant</span>` : ""}</td>
      <td class="l cls" title="${esc(t.fqn)}">${esc(t.fqn.replace("org.firstinspires.ftc.teamcode.", ""))}</td>
      <td class="l">${esc(t.robots.join(", ") || "–")}</td>
      <td title="practice / match">${np} / ${ss.length - np}</td>
      <td class="l">${last ? `<a href="/teleop/field?replay=${encodeURIComponent(last.name)}" title="Watch it">${when(last.mtime)}</a> <span class="hint">${modeOf(last)}</span>` : `<span class="hint">never</span>`}</td>
      <td class="actions"><a class="go" href="${esc(fieldHref(t, "practice", robot))}" title="Our robot alone on the field, no clock or score">Practice →</a><a class="go match" href="${esc(fieldHref(t, "match", robot))}" title="The 2:00 TELEOP, scored, with a partner and opponents">Match →</a></td>
    </tr>`;
  };
  let html = mine.map(row).join("");
  if (!mine.length) html += `<tr class="group"><td colspan="6">No TELEOP is written for ${esc(robot)} (configs/opmode-robots.yaml).</td></tr>`;
  if (rest.length) html += `<tr class="group"><td colspan="6">Written for other bots (on ${esc(robot)} they may not find their hardware)</td></tr>` + rest.map(row).join("");
  $("teleops").querySelector("tbody")!.innerHTML = html;
}

function renderRecent(): void {
  const body = $("recent").querySelector("tbody")!;
  const list = sessions.slice(0, 30);
  body.innerHTML = list.length
    ? list
        .map((s) => {
          const mode = modeOf(s);
          const tr = s.result?.teleop;
          const res = mode === "practice" ? `${s.result?.shotsFired ?? 0} shots, ${s.result?.shotsInCell ?? 0} in CELL` : tr ? `${tr.red.total} : ${tr.blue.total} · ${tr.winner === "tie" ? "tie" : tr.winner === tr.alliance ? "won" : "lost"}` : "?";
          const start = String(s.meta.scenario?.id ?? "").replace(/^teleop-/, "").replace(/-s\d+$/, "");
          return `<tr data-name="${esc(s.name)}" title="${esc(s.name)}${mode === "match" ? `\nothers: ${esc(s.meta.teleop?.lineup ?? "?")}` : ""}">
            <td class="l">${when(s.mtime)}</td><td class="l mode-${mode}">${mode}</td><td class="l">${esc(s.meta.opmode)}</td><td class="l">${esc(s.meta.robot)}</td>
            <td class="l">${esc(start)} / ${s.meta.seed}</td><td class="l">${esc(res)}</td></tr>`;
        })
        .join("")
    : `<tr><td class="l hint" colspan="6">No sessions yet.</td></tr>`;
  for (const tr of body.querySelectorAll<HTMLElement>("tr[data-name]")) tr.onclick = () => (location.href = `/teleop/field?replay=${encodeURIComponent(tr.dataset.name!)}`);
}

async function main(): Promise<void> {
  try {
    opts = (await (await fetch("/api/teleop/options")).json()) as Options;
  } catch {
    $("status").textContent = "no server: start it with bun sim view";
    return;
  }
  const sel = $<HTMLSelectElement>("robot");
  for (const r of opts.robots) {
    const o = new Option(r.name, r.name);
    o.title = r.description;
    sel.append(o);
  }
  const saved = new URLSearchParams(location.search).get("robot") ?? (JSON.parse(localStorage.getItem("sim.teleop") ?? "{}") as Record<string, string>)["tele-robot"];
  const pick = opts.teleops.find((t) => !t.disabled && t.robots.length)?.robots[0];
  sel.value = [saved, pick, opts.robots[0]?.name].find((v) => v && opts.robots.some((r) => r.name === v)) ?? "";
  sel.onchange = () => renderTeleops();
  renderTeleops();
  try {
    sessions = ((await (await fetch("/api/replays")).json()) as Session[]).filter((s) => s.meta?.environment === "teleop");
  } catch {
    /* listed without sessions */
  }
  renderTeleops();
  renderRecent();
}

void main();
