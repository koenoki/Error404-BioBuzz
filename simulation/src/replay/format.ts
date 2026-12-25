/**
 * Replay file format (version 1). One format for every renderer (R-UI3, R-UI7): a scene
 * description (objects with type and model reference), 3D pose tracks (position + quaternion),
 * events, telemetry, numeric channels and shot paths. The 2D viewer draws it top-down; a 3D
 * viewer can render the same file.
 *
 * Times are match time in seconds: 0 = START, negative during INIT, 30 = end of AUTO. A TELEOP
 * replay (meta.environment "teleop") starts at TELEOP: 0 = its START, 120 = the end of the MATCH.
 * Every robot is a scene object of type "robot"; the first is ours (the OpMode's, track "robot"),
 * the others (alliance partner, opponents) carry `role` and `label`.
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
  /** Robots with a shape from photos: footprint outline, robot frame, metres, [x0, y0, x1, y1, ...]. */
  outline?: number[];
  color?: string;
  alliance?: "red" | "blue";
  /** Robots other than ours: "partner" or "opponent", and a label such as "Partner (strong)". */
  role?: "partner" | "opponent";
  label?: string;
  /** Our robot: its mechanisms, for showing their state (viewer/bot-status.ts). Absent in older replays. */
  mechanisms?: RobotMechanisms;
}

/** Where a robot's mechanisms are (robot frame, m) and which channels tell their state. */
export interface RobotMechanisms {
  /** Most elements it holds. */
  capacity: number;
  /** Capture zone, and the power (channel "intake", + = in) from which it moves elements. */
  intake?: { x0: number; x1: number; y0: number; y1: number; minPower: number };
  /** Channels flywheel.<name>, flywheelTarget.<name>, gateOpen.<name>; x, y, yaw (rad): where and which way it fires. */
  launchers: { name: string; element: "pollen" | "nectar"; x: number; y: number; yaw: number }[];
  /** It has a FLOWER ramp (channel "ramp": 1 = down). */
  ramp: boolean;
  /** Channels power.<name>, times sign: + = forward. Left front, right front, left back, right back. */
  drive: { name: string; sign: number }[];
}

/** A camera on the robot: mount (robot frame, inches, degrees) and pinhole intrinsics (pixels). */
export interface CameraMount {
  name: string;
  xIn: number;
  yIn: number;
  zIn: number;
  yawDeg: number;
  pitchDeg: number;
  rollDeg: number;
  width: number;
  height: number;
  fx: number;
  fy: number;
  cx: number;
  cy: number;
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
  /** cell: settled in a CELL; bounced-out: went into a raised CELL and came back out; rim-out: hit a raised CELL without going in; hive: hit another part of a HIVE. */
  result: "cell" | "bounced-out" | "rim-out" | "miss" | "hive" | "out" | "flying" | "flower";
  /** For cell hits: which cell. */
  cell?: string;
  /** Shots of a robot other than ours: its object id. */
  robot?: string;
}

/**
 * A quantity over time. Sampled channels have a value per replay sample; state channels (held.pollen,
 * held.nectarRed, held.nectarBlue, intake, gateOpen.<launcher>, ramp) only one per change.
 */
export interface Channel {
  unit: string;
  t: number[];
  v: number[];
}

export interface ScoreSample {
  t: number;
  red: number;
  blue: number;
  /**
   * TELEOP: the scoreboard behind the totals, per alliance: points by kind (fouls = points from
   * the other alliance's fouls) and `parking`, its robots in the LOADING ZONE now (PARK counts at
   * the end).
   */
  detail?: Record<"red" | "blue", { tips: number; cell: number; flower: number; flowerBottom: number; garden: number; park: number; fouls: number; total: number; parking: number }>;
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
    /** "open" = empty floor, no match timer (system identification); default "match". */
    environment?: "match" | "open" | "teleop";
    /** The robot's cameras: mount (robot frame, in/deg) and intrinsics at the configured resolution. */
    cameras?: CameraMount[];
    /** The code that ran (src/history/version.ts): its source is kept in runs/sources/<version>/. Absent in older replays. */
    code?: { version: string; commit: string | null; dirty: boolean };
    /** Simulator code version (src/history/version.ts simVersion). */
    simSha?: string;
    /** Bot config hash. */
    robotSha?: string;
    /** TELEOP: match (2:00, scored; absent in older replays) or practice (alone, no clock), the other robots (lineup, as `--lineup` takes it) and who entered our NECTAR. */
    teleop?: { mode?: "match" | "practice"; lineup: string; nectarEntry: "auto" | "manual" };
  };
  scene: { field: string; objects: SceneObject[] };
  tracks: Record<string, Track>;
  /** Hive tilt (rad) over time: +0.52 = audience cell up. */
  hiveTilt: Record<"red" | "blue", { t: number[]; v: number[] }>;
  /**
   * What each FLOWER (FLOWER.positions order) holds over time, bottom first: "p" POLLEN, "r"/"b"
   * red/blue NECTAR. Absent in replays from before FLOWERs held their elements (4 POLLEN each).
   */
  flowers?: { t: number[]; kinds: string[] }[];
  /** The robot's own pose estimate (odometry / follower), field frame, if available. */
  ghost?: { t: number[]; x: number[]; y: number[]; h: number[]; source: string };
  /**
   * A path measured on the real robot, drawn over the simulated one (sim-vs-real overlay,
   * Phase 2 calibration). Field frame (m, rad). Channels named "real:<name>" are its measured
   * counterparts of the simulated channels.
   */
  overlay?: { t: number[]; x: number[]; y: number[]; h: number[]; source: string; label: string };
  /** Planned path drawn by the robot code (Pedro), field frame (m). */
  planned?: { t: number; points: [number, number][] }[];
  events: ReplayEvent[];
  telemetry: { t: number; lines: string[] }[];
  log: { t: number; level: string; msg: string }[];
  channels: Record<string, Channel>;
  shots: ShotRecord[];
  score: ScoreSample[];
  camera: {
    t: number;
    cam: string;
    pose: number[];
    tags: { id: number; cx: number; cy: number; corners: number[]; range: number }[];
    width: number;
    height: number;
    hfovDeg: number;
    /** Faithful camera: the rendered frame at half resolution (base64 grayscale PNG), at the recording rate. */
    image?: string;
  }[];
  /**
   * TELEOP: the drive team's inputs (gamepad states and actions, src/sim/gamepad-input.ts), so the
   * match can be played again against changed code (`bun sim teleop run --inputs`).
   */
  inputs?: { tp: number; t: number; pad?: 1 | 2; s?: number[]; action?: "nectar" | "end" }[];
  result: unknown;
}
