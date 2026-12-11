/**
 * Replay file format (version 1). One format for every renderer (R-UI3, R-UI7): a scene
 * description (objects with type and model reference), 3D pose tracks (position + quaternion),
 * events, telemetry, numeric channels and shot paths. The 2D viewer draws it top-down; a 3D
 * viewer can render the same file.
 *
 * Times are match time in seconds: 0 = START, negative during INIT, 30 = end of AUTO.
 * Positions are metres in the field frame (+X toward blue wall, +Y away from audience, +Z up).
 */

export const REPLAY_VERSION = 1;

export interface SceneObject {
  id: string;
  type: "robot" | "pollen" | "nectarRed" | "nectarBlue" | "hive";
  /** Model reference for renderers: robot config name, element kind, "hive-red"/"hive-blue". */
  model: string;
  /** Characteristic dimensions (m): robots {l, w, h}; balls {r}. */
  dims: Record<string, number>;
  color?: string;
  alliance?: "red" | "blue";
}

/**
 * A pose track: parallel arrays. `p` holds 7 numbers per sample: x, y, z (mm, rounded) and
 * qw, qx, qy, qz (x1e4, rounded). Samples are only written when the object moved.
 * `hidden` lists [from, to) intervals when the object is not on the field (held, in flight, scored).
 */
export interface Track {
  t: number[];
  p: number[];
  hidden?: [number, number][];
}

export interface ReplayEvent {
  t: number;
  type: string;
  /** Free-form details (shot id, element, alliance, points, message...). */
  [k: string]: unknown;
}

export interface ShotRecord {
  id: number;
  t: number;
  launcher: string;
  element: string;
  /** Path samples in mm: [x, y, z, ...] every ~10 ms. */
  path: number[];
  result: "cell" | "miss" | "hive" | "out" | "flying";
  /** For cell hits: which cell. */
  cell?: string;
}

export interface Channel {
  unit: string;
  t: number[];
  v: number[];
}

export interface ScoreSample {
  t: number;
  red: number;
  blue: number;
}

export interface Replay {
  version: number;
  meta: {
    opmode: string;
    javaClass: string;
    variant?: string;
    scenario: unknown;
    seed: number;
    robot: string;
    createdAt: string;
    durationS: number;
    simVersion: string;
  };
  scene: { field: string; objects: SceneObject[] };
  tracks: Record<string, Track>;
  /** Hive tilt (rad) over time: +0.52 = audience cell up. */
  hiveTilt: Record<"red" | "blue", { t: number[]; v: number[] }>;
  /** The robot's own pose estimate (odometry / follower), field frame, if available. */
  ghost?: { t: number[]; x: number[]; y: number[]; h: number[]; source: string };
  /** Planned path drawn by the robot code (Pedro), field frame (m). */
  planned?: { t: number; points: [number, number][] }[];
  events: ReplayEvent[];
  telemetry: { t: number; lines: string[] }[];
  log: { t: number; level: string; msg: string }[];
  channels: Record<string, Channel>;
  shots: ShotRecord[];
  score: ScoreSample[];
  camera: { t: number; cam: string; pose: number[]; tags: { id: number; cx: number; cy: number; corners: number[]; range: number }[]; width: number; height: number; hfovDeg: number }[];
  result: unknown;
}
