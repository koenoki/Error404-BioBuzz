/** Replay files: gzip-compressed JSON (`*.replay.json.gz`). */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { Replay } from "./format.ts";
import { REPLAY_VERSION } from "./format.ts";

export function writeReplay(path: string, r: Replay): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, Bun.gzipSync(new TextEncoder().encode(JSON.stringify(r))));
}

export function readReplay(path: string): Replay {
  const raw = readFileSync(path);
  const text = path.endsWith(".gz") ? new TextDecoder().decode(Bun.gunzipSync(raw)) : raw.toString("utf8");
  const r = JSON.parse(text) as Replay;
  if (r.version !== REPLAY_VERSION) throw new Error(`${path}: replay version ${r.version}, expected ${REPLAY_VERSION}`);
  return r;
}

/** File-name-safe slug. */
export function slug(s: string): string {
  return s.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "");
}
