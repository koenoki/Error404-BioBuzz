/**
 * System-identification logs: the CSV that TeamCode's sysid/SimSysId.java writes on the robot (and,
 * identically, in the simulator).
 *
 *   # sysid,2
 *   # loops,<n>
 *   # drive,<lf>,<rf>,<lb>,<rb>
 *   # pidf,<p>,<i>,<d>,<f>
 *   # imu,yes|no
 *   # pinpoint,yes|no
 *   # seg,<index>,<name>,<kind>          kind = drive | launcher:<motor name>
 *   t,ti,tp,tc,seg,vbat,pw.<m>,pos.<m>,vel.<m>,...,imu.yaw,imu.rate,pp.x,pp.y,pp.h,mode.<l>,pw.<l>,vt.<l>,pos.<l>,vel.<l>,...
 *
 * One row per robot loop, times in seconds after START: `t` = right after the encoder bulk reads,
 * `ti` = after the IMU reads, `tp` = after the Pinpoint read, `tc` = after the commands in that row
 * were written. Powers, positions and velocities are in each motor's own direction (the logger
 * sets every motor FORWARD). Empty fields = device not present.
 */
import { readFileSync } from "node:fs";

export interface Segment {
  index: number;
  name: string;
  kind: string;
  /** Row range [start, end). */
  start: number;
  end: number;
}

export interface SysIdLog {
  file: string;
  version: number;
  /** Drive motor names: left front, right front, left back, right back. */
  drive: [string, string, string, string];
  /** Launcher motor names present in the log. */
  launchers: string[];
  pidf: { p: number; i: number; d: number; f: number };
  imu: boolean;
  pinpoint: boolean;
  segments: Segment[];
  rows: number;
  /** Column by name (NaN where empty). */
  col(name: string): Float64Array;
  has(name: string): boolean;
}

export function parseSysIdLog(text: string, file = "<log>"): SysIdLog {
  const lines = text.split(/\r?\n/);
  const meta = new Map<string, string[]>();
  const segs: { index: number; name: string; kind: string }[] = [];
  let i = 0;
  for (; i < lines.length && lines[i]!.startsWith("#"); i++) {
    const parts = lines[i]!.slice(1).trim().split(",");
    const key = parts[0]!;
    if (key === "seg") segs.push({ index: Number(parts[1]), name: parts[2]!, kind: parts.slice(3).join(",") });
    else meta.set(key, parts.slice(1));
  }
  if (!meta.has("sysid")) throw new Error(`${file}: not a system-identification log (missing "# sysid" header)`);
  const version = Number(meta.get("sysid")![0]);
  if (version !== 2) throw new Error(`${file}: unsupported sysid log version ${version} (this simulator reads version 2)`);
  const header = (lines[i++] ?? "").split(",");
  const need = ["t", "ti", "tp", "tc", "seg", "vbat"];
  for (const n of need) if (!header.includes(n)) throw new Error(`${file}: missing column "${n}"`);
  const data: string[][] = [];
  for (; i < lines.length; i++) {
    const l = lines[i]!;
    if (!l.trim()) continue;
    const f = l.split(",");
    if (f.length !== header.length) throw new Error(`${file}: line ${i + 1} has ${f.length} fields, expected ${header.length}`);
    data.push(f);
  }
  const cols = new Map<string, Float64Array>();
  header.forEach((name, c) => {
    const a = new Float64Array(data.length);
    for (let r = 0; r < data.length; r++) {
      const s = data[r]![c]!;
      a[r] = s === "" ? Number.NaN : Number(s);
    }
    cols.set(name, a);
  });
  const segCol = cols.get("seg")!;
  const segments: Segment[] = segs.map((s) => {
    let start = -1;
    let end = -1;
    for (let r = 0; r < data.length; r++)
      if (segCol[r] === s.index) {
        if (start < 0) start = r;
        end = r + 1;
      }
    return { ...s, start: Math.max(0, start), end: Math.max(0, end) };
  });
  const drive = meta.get("drive");
  if (!drive || drive.length !== 4) throw new Error(`${file}: missing "# drive" header with four motor names`);
  const pidf = (meta.get("pidf") ?? ["0", "0", "0", "0"]).map(Number);
  const launchers = header.filter((h) => h.startsWith("mode.")).map((h) => h.slice(5));
  return {
    file,
    version,
    drive: drive as SysIdLog["drive"],
    launchers,
    pidf: { p: pidf[0]!, i: pidf[1]!, d: pidf[2]!, f: pidf[3]! },
    imu: meta.get("imu")?.[0] === "yes",
    pinpoint: meta.get("pinpoint")?.[0] === "yes",
    segments,
    rows: data.length,
    col(name: string): Float64Array {
      const c = cols.get(name);
      if (!c) throw new Error(`${file}: no column "${name}"`);
      return c;
    },
    has: (name: string) => cols.has(name),
  };
}

export function readSysIdLog(path: string): SysIdLog {
  return parseSysIdLog(readFileSync(path, "utf8"), path);
}

/** Row range covering every segment of a kind ("drive" or "launcher:<motor>"). */
export function rangeOf(log: SysIdLog, kind: string): [number, number] | null {
  const s = log.segments.filter((g) => g.kind === kind && g.end > g.start);
  if (!s.length) return null;
  return [Math.min(...s.map((g) => g.start)), Math.max(...s.map((g) => g.end))];
}

/** Segments kept out of the fit to check it (names starting "check_"). */
export const isCheckSegment = (s: Segment) => s.name.startsWith("check_");
