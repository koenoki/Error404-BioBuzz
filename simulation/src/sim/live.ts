/**
 * Live TELEOP: what has happened since the last look, as a delta a viewer appends to the replay it
 * is drawing (viewer/teleop.ts applyLiveDelta). Reads Simulation.liveState() without copying it;
 * only new samples cross to the browser.
 */
import type { Simulation } from "./simulation.ts";
import type { ReplayEvent, SceneObject, ShotRecord } from "../replay/format.ts";

export interface LiveDelta {
  /** Match time of the newest physics step (s). */
  t: number;
  started: boolean;
  periodS: number;
  endS: number;
  /** The scene, when its objects changed (new elements came on the field). */
  objects?: SceneObject[];
  /** Per track: new samples (t, p) and newly closed hidden intervals. */
  tracks: Record<string, { t: number[]; p: number[]; hidden?: [number, number][] }>;
  /** Elements off the field now, since when: the viewer hides them from then on. */
  hiddenNow: Record<string, number>;
  hiveTilt: Record<"red" | "blue", { t: number[]; v: number[] }>;
  flowers: { t: number[]; kinds: string[] }[];
  ghost?: { t: number[]; x: number[]; y: number[]; h: number[]; source: string };
  events: ReplayEvent[];
  telemetry: { t: number; lines: string[] }[];
  channels: Record<string, { unit: string; t: number[]; v: number[] }>;
  /** Shots from index `shotsFrom` on, whole (a shot's path and result change while it flies). */
  shotsFrom: number;
  shots: ShotRecord[];
  /** Shots still in the air (indices into the replay's shots): their path ends where the ball is now. */
  flying: number[];
  score: { t: number; red: number; blue: number }[];
}

const r3 = (x: number) => (Number.isFinite(x) ? Math.round(x * 1000) / 1000 : -99);

export class LiveCursor {
  private objects = -1;
  private tracks = new Map<string, { n: number; hidden: number }>();
  private tilt = { red: 0, blue: 0 };
  private flowers: number[] = [];
  private ghost = 0;
  private events = 0;
  private telemetry = 0;
  private channels = new Map<string, number>();
  private shotsFrom = 0;
  private score = 0;

  constructor(private readonly sim: Simulation) {}

  delta(): LiveDelta {
    const s = this.sim.liveState();
    const d: LiveDelta = {
      t: r3(s.matchT),
      started: s.started,
      periodS: s.periodS,
      endS: s.endS,
      tracks: {},
      hiddenNow: s.hiddenNow,
      hiveTilt: { red: { t: [], v: [] }, blue: { t: [], v: [] } },
      flowers: [],
      events: [],
      telemetry: [],
      channels: {},
      shotsFrom: this.shotsFrom,
      shots: [],
      flying: s.flying,
      score: [],
    };
    if (s.objects.length !== this.objects) {
      d.objects = s.objects;
      this.objects = s.objects.length;
    }
    for (const [id, tr] of Object.entries(s.tracks)) {
      const c = this.tracks.get(id) ?? { n: 0, hidden: 0 };
      const hidden = tr.hidden ?? [];
      if (tr.t.length > c.n || hidden.length > c.hidden) {
        d.tracks[id] = { t: tr.t.slice(c.n), p: tr.p.slice(c.n * 7, tr.t.length * 7), hidden: hidden.length > c.hidden ? hidden.slice(c.hidden) : undefined };
        this.tracks.set(id, { n: tr.t.length, hidden: hidden.length });
      }
    }
    for (const a of ["red", "blue"] as const) {
      const h = s.hiveTilt[a];
      d.hiveTilt[a] = { t: h.t.slice(this.tilt[a]), v: h.v.slice(this.tilt[a]) };
      this.tilt[a] = h.t.length;
    }
    d.flowers = s.flowers.map((f, i) => {
      const n = this.flowers[i] ?? 0;
      this.flowers[i] = f.t.length;
      return { t: f.t.slice(n), kinds: f.kinds.slice(n) };
    });
    if (s.ghost) {
      const g = s.ghost;
      if (g.t.length < this.ghost) this.ghost = 0; // replaced by another source
      d.ghost = { t: g.t.slice(this.ghost), x: g.x.slice(this.ghost), y: g.y.slice(this.ghost), h: g.h.slice(this.ghost), source: g.source };
      this.ghost = g.t.length;
    }
    d.events = s.events.slice(this.events).map((e) => ({ ...e, t: r3(e.t) }));
    this.events = s.events.length;
    d.telemetry = s.telemetry.slice(this.telemetry).map((f) => ({ t: r3(f.t), lines: f.lines }));
    this.telemetry = s.telemetry.length;
    for (const [k, ch] of Object.entries(s.channels)) {
      const n = this.channels.get(k) ?? 0;
      if (ch.t.length > n) d.channels[k] = { unit: ch.unit, t: ch.t.slice(n), v: ch.v.slice(n) };
      this.channels.set(k, ch.t.length);
    }
    d.shots = s.shots.slice(this.shotsFrom);
    // next time, from the first shot still in the air (one off the HIVE's rim has its result but flies on)
    this.shotsFrom = Math.min(s.shots.length, ...s.flying);
    d.score = s.score.slice(this.score);
    this.score = s.score.length;
    return d;
  }
}
