/**
 * /api/teleop/...: TELEOP sessions (practice or match) from the /teleop and /teleop/field pages.
 *
 *   GET  /api/teleop/options   { teleops: [{ fqn, name, disabled, robots, variant, controls }], robots: [{ name, description }],
 *                                starts: [{ name, description, alliance }], levels: [{ name, ... }], defaultLineup }
 *   WS   /api/teleop/live      one live match per connection. Client → server (JSON):
 *                                { type: "start", cfg: { opmode, mode?: "match"|"practice", robot?, start?, lineup?, seed?, nectarEntry? } }
 *                                { type: "pad", pad: 1|2, s: number[] }   (PAD_FIELDS order, src/sim/gamepad-input.ts)
 *                                { type: "pause", on: boolean }  { type: "nectar" }  { type: "end" }
 *                              Server → client: the worker's messages (src/cli/teleop-live.ts FromWorker):
 *                                ready, delta (src/sim/live.ts), done { replay, result }, error { message }.
 *                              Closing the connection ends the match (its replay is still saved).
 *
 * The match runs in a worker thread (src/cli/teleop-worker.ts), paced to the wall clock; its replay
 * (with the inputs, for `bun sim teleop run --inputs`) goes to runs/ when it ends.
 */
import { existsSync, readdirSync } from "node:fs";
import { basename, join } from "node:path";
import type { ServerWebSocket, WebSocketHandler } from "bun";
import { SIM_ROOT } from "../../src/sim/run.ts";
import { loadStarts } from "../../src/sim/starts.ts";
import { loadRobotConfig } from "../../src/robot/config.ts";
import { SKILLS } from "../../src/sim/bots/driver.ts";
import { PAD_SIZE } from "../../src/sim/gamepad-input.ts";
import { DEFAULT_LINEUP, listTeleOps } from "../../src/cli/teleop.ts";
import { CTRL, SAB_BYTES, views, type FromWorker, type ToWorker } from "../../src/cli/teleop-live.ts";

const ROBOTS_DIR = join(SIM_ROOT, "configs/robots");
const WORKER_URL = new URL("../../src/cli/teleop-worker.ts", import.meta.url).href;

function options() {
  const robots = (existsSync(ROBOTS_DIR) ? readdirSync(ROBOTS_DIR) : [])
    .filter((f) => f.endsWith(".yaml"))
    .map((f) => basename(f, ".yaml"))
    .sort()
    .map((name) => {
      let description = "";
      try {
        description = loadRobotConfig(join(ROBOTS_DIR, `${name}.yaml`)).description ?? "";
      } catch {
        /* listed anyway */
      }
      return { name, description };
    });
  const starts = Object.entries(loadStarts()).map(([name, s]) => ({ name, description: s.description ?? "", alliance: s.alliance }));
  const levels = Object.entries(SKILLS).map(([name, s]) => ({ name, ...s }));
  return { teleops: listTeleOps(), robots, starts, levels, defaultLineup: DEFAULT_LINEUP };
}

interface Session {
  worker: Worker | null;
  sab: SharedArrayBuffer;
  done: boolean;
}

export interface TeleopSocketData {
  teleop?: Session;
}

export function teleopRoutes(_runsDir: string) {
  return {
    "/api/teleop/options": () => {
      try {
        return Response.json(options());
      } catch (e) {
        return Response.json({ error: (e as Error).message }, { status: 500 });
      }
    },
  };
}

/** Upgrades /api/teleop/live requests to a WebSocket (call from the server's fetch). */
export function upgradeTeleop(req: Request, server: { upgrade(req: Request, o: { data: TeleopSocketData }): boolean }): Response | undefined {
  if (new URL(req.url).pathname !== "/api/teleop/live") return undefined;
  return server.upgrade(req, { data: {} }) ? new Response(null) : new Response("WebSocket expected", { status: 400 });
}

function endSession(s: Session): void {
  const { ctrl } = views(s.sab);
  Atomics.store(ctrl, CTRL.end, 1);
  Atomics.store(ctrl, CTRL.paused, 0);
  Atomics.add(ctrl, CTRL.wake, 1);
  Atomics.notify(ctrl, CTRL.wake);
}

export function teleopWebSocket(runsDir: string): WebSocketHandler<TeleopSocketData> {
  const send = (ws: ServerWebSocket<TeleopSocketData>, m: FromWorker) => {
    if (ws.readyState === 1) ws.send(JSON.stringify(m));
  };
  return {
    message(ws, raw) {
      let m: { type: string; [k: string]: unknown };
      try {
        m = JSON.parse(String(raw));
      } catch {
        return;
      }
      const s = ws.data.teleop;
      if (m.type === "start") {
        if (s && !s.done) return send(ws, { type: "error", message: "a match is already running on this connection" });
        const sab = new SharedArrayBuffer(SAB_BYTES);
        const worker = new Worker(WORKER_URL);
        const sess: Session = { worker, sab, done: false };
        ws.data.teleop = sess;
        worker.onmessage = (e: MessageEvent<FromWorker>) => {
          send(ws, e.data);
          if (e.data.type === "done" || e.data.type === "error") {
            sess.done = true;
            worker.terminate();
            sess.worker = null;
          }
        };
        worker.onerror = (e) => {
          send(ws, { type: "error", message: e.message });
          sess.done = true;
          worker.terminate();
        };
        worker.postMessage({ type: "start", cfg: m.cfg as ToWorker["cfg"], sab, runsDir } satisfies ToWorker);
        return;
      }
      if (!s || s.done) return;
      const { ctrl, pads } = views(s.sab);
      if (m.type === "pad") {
        const k = m.pad === 2 ? 1 : 0;
        const st = Array.isArray(m.s) ? (m.s as unknown[]) : [];
        for (let i = 0; i < PAD_SIZE; i++) {
          const v = Number(st[i] ?? 0);
          pads[k * PAD_SIZE + i] = Number.isFinite(v) ? Math.max(-1, Math.min(1, v)) : 0;
        }
      } else if (m.type === "pause") {
        Atomics.store(ctrl, CTRL.paused, m.on ? 1 : 0);
        Atomics.add(ctrl, CTRL.wake, 1);
        Atomics.notify(ctrl, CTRL.wake);
      } else if (m.type === "nectar") Atomics.add(ctrl, CTRL.nectar, 1);
      else if (m.type === "end") endSession(s);
    },
    close(ws) {
      const s = ws.data.teleop;
      if (!s || s.done) return;
      // the match ends; the worker saves the replay, then is let go
      endSession(s);
      setTimeout(() => s.worker?.terminate(), 60_000);
    },
  };
}
