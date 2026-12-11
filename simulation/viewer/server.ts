/**
 * Local replay viewer server. Serves the viewer page (bundled by Bun from viewer/index.html) and
 * the replay files in runs/.
 *
 *   GET /                      viewer
 *   GET /api/replays           [{ name, size, mtime, meta, result }] newest first
 *   GET /api/replays/:name     the replay JSON (gzip-encoded on the wire)
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import index from "./index.html";

export interface ViewerOptions {
  port: number;
  hostname: string;
  runsDir: string;
}

interface Summary {
  name: string;
  size: number;
  mtime: number;
  meta: unknown;
  result: unknown;
}

const summaryCache = new Map<string, { mtime: number; s: Summary }>();

function summarize(runsDir: string, name: string): Summary | null {
  const p = join(runsDir, name);
  const st = statSync(p);
  const hit = summaryCache.get(name);
  if (hit && hit.mtime === st.mtimeMs) return hit.s;
  try {
    const r = JSON.parse(new TextDecoder().decode(Bun.gunzipSync(readFileSync(p))));
    const s: Summary = { name, size: st.size, mtime: st.mtimeMs, meta: r.meta, result: r.result };
    summaryCache.set(name, { mtime: st.mtimeMs, s });
    return s;
  } catch {
    return null;
  }
}

/** Replay files under runsDir (including one level of subdirectories, e.g. batch runs). */
function listReplays(runsDir: string): string[] {
  if (!existsSync(runsDir)) return [];
  const out: string[] = [];
  for (const f of readdirSync(runsDir)) {
    const p = join(runsDir, f);
    if (f.endsWith(".replay.json.gz")) out.push(f);
    else if (statSync(p).isDirectory()) for (const g of readdirSync(p)) if (g.endsWith(".replay.json.gz")) out.push(`${f}/${g}`);
  }
  return out;
}

export function startViewer(opts: ViewerOptions) {
  const safe = (name: string) => !name.includes("..") && name.endsWith(".replay.json.gz");
  return Bun.serve({
    port: opts.port,
    hostname: opts.hostname,
    development: false,
    routes: {
      "/": index,
      "/api/replays": () => {
        const list = listReplays(opts.runsDir)
          .map((n) => summarize(opts.runsDir, n))
          .filter((s): s is Summary => s !== null)
          .sort((a, b) => b.mtime - a.mtime);
        return Response.json(list);
      },
      "/api/replays/*": (req) => {
        const name = decodeURIComponent(new URL(req.url).pathname.slice("/api/replays/".length));
        const p = join(opts.runsDir, name);
        if (!safe(name) || !existsSync(p)) return new Response("not found", { status: 404 });
        return new Response(readFileSync(p), { headers: { "content-type": "application/json", "content-encoding": "gzip", "cache-control": "no-cache" } });
      },
    },
    fetch() {
      return new Response("not found", { status: 404 });
    },
  });
}
