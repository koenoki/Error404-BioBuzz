/**
 * One simulated match for one robot: physics world, robot, field state, rules and recording,
 * plus the Host interface the simulated SDK runs on.
 *
 * Clocks: `tCode` is the OpMode's clock (advanced by SDK calls); `tPhys` is the physics clock.
 * Whenever code time advances, physics steps until it catches up, so sensor reads always see the
 * world as of the current code time (to within one physics step).
 */
import { initPhysics, PhysicsWorld, quatZ, yawOf, RAPIER } from "../physics/world.ts";
import { Battery, MotorUnit, motorSpec } from "../physics/motor.ts";
import type { MecanumDrive, WheelState } from "../physics/drivetrain.ts";
import { buildDrive, motorScales, yawInertiaOf } from "../physics/robot-model.ts";
import type { RobotConfig, CameraConfig, QueueSensorConfig } from "../robot/config.ts";
import { encoderPosition, newHub, newMotorPort, newServoPort, type CameraDetection, type CameraPort, type DevicePort, type DistancePort, type Hub, type ImuPort, type MotorPort, type PinpointPort, type ServoPort } from "../sdk/ports.ts";
import { OpModeStopped, VirtualFiles, type CostModel, type Host, type TelemetryFrame } from "../sdk/host.ts";
import { Launcher, stepServo } from "../mechanisms/launcher.ts";
import { launchSpin, makeProjectile, stepProjectile, type Projectile } from "../mechanisms/projectile.ts";
import { CellEpisode, cellKey, cellScene, hiveBallSpec, nearCells, packCell, ZONE_MARGIN, type CellRef, type RestingBall } from "../field/cellContact.ts";
import { insideCell } from "../field/hiveMesh.ts";
import { cellBox, cellFrame, crossesOpening, hivePivot, pointInBox, restTilt, segmentHitsBox, type CellFrame } from "../field/hive.ts";
import { SHOT_SPEED_MS, tips, type TipModel } from "../field/tip.ts";
import { ELEMENT, FIELD, FLOWER, FOULS, HIVE, POINTS, ROBOT_RULES, ZONES, flowerAxis, m, type Alliance, type CellSide, type ElementKind } from "../field/spec.ts";
import { footprint, placeOutline, polyOverlapsRect, quatYaw, sub, wrapAngle, type V3 } from "../field/geometry.ts";
import { anyTagInView, cameraPose, detectTags, type CameraNoise, type LineBlocked } from "../sensors/camera.ts";
import { FaithfulCamera } from "../vision/faithful.ts";
import { encodeGrayPng } from "../vision/png.ts";
import { Rng } from "./rng.ts";
import type { Scenario, StartPose } from "./scenario.ts";
import type { Replay, ReplayEvent, SceneObject, ShotRecord, Track } from "../replay/format.ts";
import { REPLAY_VERSION } from "../replay/format.ts";

export const SIM_VERSION = "0.1.0";

export interface SimOptions {
  /** Physics step (s). */
  dt?: number;
  /** Drivetrain substeps per physics step. */
  driveSubsteps?: number;
  /** Record a replay (default true). */
  record?: boolean;
  /** Replay sample period (s). */
  samplePeriod?: number;
  /** Seconds after STOP that robot code may keep running before it is force-stopped. */
  stopGraceS?: number;
  /**
   * "match" (default): the BIOBUZZ field, game elements, rules and the 30 s AUTO timer.
   * "open": an empty floor and no match timer, like running an OpMode in the shop (system
   * identification); the OpMode runs until it returns or maxS after START.
   */
  environment?: "match" | "open";
  /** Open environment: STOP is pressed this many seconds after START. */
  maxS?: number;
  /**
   * Camera fidelity (R-V3): "fast" (default) computes detections from geometry; "faithful" renders
   * every frame and runs the real AprilTag detector on it (about 100x slower while tags are in view).
   */
  camera?: "fast" | "faithful";
  /** Faithful mode: recorded frames per second in the replay (0 = none; default 5). */
  recordFramesFps?: number;
  /**
   * What happens at the HIVE. "physics" (default): a ball near a CELL meets its walls, its rim and
   * the balls already in it (src/field/cellContact.ts, shared with the launcher simulator), with
   * its spin: it can bounce back out. "opening": the old rule, any ball crossing a raised CELL's
   * opening is in (faster; for comparison).
   */
  hiveContact?: "physics" | "opening";
}

type ElementState = "field" | "held" | "flight" | "cell" | "out" | "staged";

interface Element {
  id: number;
  kind: ElementKind;
  state: ElementState;
  body: RAPIER.RigidBody | null;
  cell: { alliance: Alliance; side: CellSide } | null;
  /** Which launcher queue holds it. */
  holder: string | null;
  /** Physics time at which a held element reaches its launcher's queue (the sorter's delay). */
  readyAt: number;
  track: Track;
  lastRec: number[] | null;
  hiddenSince: number | null;
}

interface HiveState {
  alliance: Alliance;
  upCell: CellSide;
  tilt: number;
  tipping: { start: number; from: number; to: number; newUp: CellSide } | null;
  tips: number[];
}

export interface MatchResult {
  ok: boolean;
  crashed: string | null;
  /** AUTO points earned by our alliance (LEAVE + PARK + TIPs completed before TELEOP). */
  autoPoints: number;
  /** Foul points credited to the opponent (G407 STRATEGIC: a MAJOR FOUL). */
  foulPoints: number;
  /** What a variant is judged by: autoPoints - foulPoints. */
  score: number;
  /** G407 (more than 4 elements CONTROLLED) in AUTO: instances of 5+, those longer than MOMENTARY, the most held, and whether it reads as STRATEGIC. */
  g407: { instances: number; longInstances: number; maxHeld: number; strategic: boolean };
  leave: boolean;
  park: boolean;
  tips: number;
  tipTimes: number[];
  /** Elements in our up cell at the end of the transition (scored 2 each only at match end; informational). */
  cellElements: number;
  shotsFired: number;
  shotsInCell: number;
  /** Our shots that went into a raised CELL and came back out, and that hit a CELL's rim without going in. */
  shotsBouncedOut: number;
  shotsRimOut: number;
  dropped: number;
  collisions: number;
  hiveContacts: number;
  crossedCenter: boolean;
  violations: string[];
  startViolations: string[];
  maxHeld: number;
  /** Scoring elements the robot holds when AUTO ends (carried into TELEOP). */
  heldAtAutoEnd: number;
  /** Partner POLLEN that went into our CELL (Scenario.partner). */
  partnerScored: number;
  /** Final robot pose (in, deg). */
  final: { xIn: number; yIn: number; headingDeg: number };
  loopHz: number;
  timeline: { t: number; type: string }[];
  /** Camera frames processed, frames with at least one tag, tag detections; faithful: frames rendered. */
  camera?: {
    mode: "fast" | "faithful";
    frames: number;
    withTags: number;
    detections: number;
    rendered: number;
    renderMs: number;
    /** Faithful mode: the fast model on the same frames. */
    shadowFastWithTags: number;
    shadowFastDetections: number;
  };
}

const AUTO_S = ROBOT_RULES.autoSeconds;

/**
 * Start pose (m, rad) including placement error. `xIn: "wall"` places the robot flush against
 * its alliance wall, `yIn: "wall"` against the end wall behind its own HIVE's raised cell, at its
 * final heading (heading error included), as the drive team pushes it against the wall (G304.C):
 * the part of the placement error normal to that wall does not apply. Shared with the launcher
 * simulator, which places its robot the same way. An "aim:<alliance>" heading turns the robot's
 * launchers (the first launcher's yaw, or `aimYawDeg`) toward that CELL.
 */
export function placeStart(s: StartPose, e: { xIn: number; yIn: number; headingDeg: number }, r: RobotConfig, hiveUp: Record<Alliance, CellSide>, open = false, aimYawDeg?: number): { x: number; y: number; h: number } {
  if (open) {
    // open floor: the given pose, or the origin facing +x
    const h = typeof s.heading === "number" ? s.heading : 0;
    const num = (v: number | "wall") => (v === "wall" ? 0 : v);
    return { x: m(num(s.xIn) + e.xIn), y: m(num(s.yIn) + e.yIn), h: ((h + e.headingDeg) * Math.PI) / 180 };
  }
  if (s.xIn === "wall" && s.yIn === "wall") throw new Error("a start can be flush against one wall only: give a number for x or y");
  // "wall" in y: the end wall behind our own HIVE's raised cell (audience end = -y)
  const ySign = hiveUp[s.alliance] === "audience" ? -1 : 1;
  const xSign = s.alliance === "red" ? -1 : 1;
  // centre offset that puts the footprint flush against a wall, at heading h
  const flush = (h: number, axis: "x" | "y", sign: number) => {
    const fp = robotFootprint(r, 0, 0, h);
    const v = fp.map((q) => q[axis]);
    return sign < 0 ? -FIELD.halfIn - Math.min(...v) : FIELD.halfIn - Math.max(...v);
  };
  const aimYaw = ((aimYawDeg ?? (r.launchers ?? [])[0]?.exit.yawDeg ?? 0) * Math.PI) / 180;
  const headingAt = (x: number, y: number) => {
    if (typeof s.heading === "number") return (s.heading * Math.PI) / 180;
    const target = s.heading.startsWith("aim:") ? (s.heading.slice(4) as Alliance) : s.alliance;
    const f = cellFrame(target, hiveUp[target], restTilt(hiveUp[target]));
    // "aim" turns the robot's launchers toward the CELL, not its +x: a robot that shoots out of
    // its back (two-shooter-bot, launcher yaw 180) faces away from the HIVE
    return Math.atan2(f.openingCenter.y - m(y), f.openingCenter.x - m(x)) - aimYaw;
  };
  const wallAxis = s.xIn === "wall" ? "x" : s.yIn === "wall" ? "y" : null;
  let x = s.xIn === "wall" ? xSign * (FIELD.halfIn - r.lengthIn / 2) : s.xIn + e.xIn;
  let y = s.yIn === "wall" ? ySign * (FIELD.halfIn - r.lengthIn / 2) : s.yIn + e.yIn;
  let h: number;
  if (wallAxis) {
    // heading and wall position depend on each other: iterate to a fixed point. The placement
    // error along the wall normal does not apply: the drive team pushes the robot flush (G304.C).
    const place = (hh: number) => {
      if (wallAxis === "x") x = flush(hh, "x", xSign);
      else y = flush(hh, "y", ySign);
    };
    h = headingAt(x, y);
    for (let i = 0; i < 6; i++) {
      place(h);
      h = headingAt(x, y);
    }
    h += (e.headingDeg * Math.PI) / 180;
    place(h);
  } else {
    h = headingAt(x, y) + (e.headingDeg * Math.PI) / 180;
  }
  return { x: m(x), y: m(y), h };
}

/** The launcher simulator's name for an element kind. */
function ballKindOf(k: ElementKind): "pollen" | "nectar" {
  return k === "pollen" ? "pollen" : "nectar";
}

/** The robot's outline on the floor (inches) at (x, y) heading h: its shape's, or the box's. */
export function robotFootprint(r: RobotConfig, x: number, y: number, h: number): { x: number; y: number }[] {
  return r.shape ? placeOutline(x, y, h, r.shape.footprintIn) : footprint(x, y, h, r.lengthIn, r.widthIn);
}
const END_S = ROBOT_RULES.autoSeconds + ROBOT_RULES.transitionSeconds;

/** Where and how fast a shot left, before the launcher's efficiency and spread were applied. */
export interface LaunchState {
  launcher: string;
  /** Flywheel surface speed, m/s. */
  surface: number;
  /** Exit point (m, field frame), robot heading (rad) and robot velocity (m/s). */
  x: number;
  y: number;
  z: number;
  heading: number;
  vx: number;
  vy: number;
}

export class Simulation implements Host {
  // ---- clocks
  private tCode = 0;
  private tPhys = 0;
  private tStart = Number.POSITIVE_INFINITY;
  private tInitDone: number | null = null;
  private codeEnded = false;
  private tCodeEnded = 0;
  readonly costs: CostModel = { loop: 2e-6, check: 5e-5, telemetry: 1e-4 };
  readonly files = new VirtualFiles();
  /** STOP time after START (30 s AUTO in a match, maxS in the open environment). */
  private readonly autoS: number;
  /** End of the recorded period after START (AUTO + transition in a match). */
  private readonly endS: number;
  readonly open: boolean;

  // ---- world
  physics!: PhysicsWorld;
  robotBody!: RAPIER.RigidBody;
  private drive!: MecanumDrive;
  private wheels: WheelState[] = [];
  private battery!: Battery;
  private hubs = new Map<string, Hub>();
  private ports = new Map<string, DevicePort>();
  private motorUnits = new Map<string, MotorUnit>();
  private launchers: Launcher[] = [];
  private freeMotors: { unit: MotorUnit; omega: number; inertia: number }[] = [];
  private servos: ServoPort[] = [];
  private imu: ImuPort | null = null;
  private pinpoint: { port: PinpointPort; est: { x: number; y: number; h: number }; prev: { x: number; y: number; h: number } } | null = null;
  private cameras: {
    cfg: CameraConfig;
    port: CameraPort;
    nextFrame: number;
    pending: { publishAt: number; dets: any[]; t: number }[];
    faithful: FaithfulCamera | null;
    nextRecordedImage: number;
  }[] = [];
  /** Faithful-camera statistics: frames rendered, frames skipped (no tag could be in view). */
  readonly cameraStats = { frames: 0, withTags: 0, detections: 0, rendered: 0, renderMs: 0, shadowFastWithTags: 0, shadowFastDetections: 0 };
  /** Faithful mode: the fast model evaluated on the same frames (own random stream), for comparison. */
  private rngShadow: Rng | null = null;
  private intake: { capturing: Map<number, number> } = { capturing: new Map() };
  private elements = new Map<number, Element>();
  private projectiles: Projectile[] = [];
  private hives: Record<Alliance, HiveState>;
  private rng: Rng;
  private rngShots: Rng;
  private rngSensors: Rng;
  private rngField: Rng;
  private rngCode: Rng;
  private camNoise: CameraNoise;

  // ---- match bookkeeping
  private events: ReplayEvent[] = [];
  private telemetryFrames: { t: number; lines: string[] }[] = [];
  private logs: { t: number; level: string; msg: string }[] = [];
  private shots: ShotRecord[] = [];
  /** Launch conditions of every shot before spread (for hit-rate calibration, src/calib/hitrate.ts). */
  readonly launches: LaunchState[] = [];
  private robotTrack: Track = { t: [], p: [] };
  private ghost: { t: number[]; x: number[]; y: number[]; h: number[]; source: string } | null = null;
  private channels: Record<string, { unit: string; t: number[]; v: number[] }> = {};
  private camFrames: Replay["camera"] = [];
  private hiveTilt: Replay["hiveTilt"] = { red: { t: [], v: [] }, blue: { t: [], v: [] } };
  private scoreSamples: Replay["score"] = [];
  private nextSample = -Infinity;
  private autoSnapshot: { leave: boolean; park: boolean; held: number } | null = null;
  private shotsFired = 0;
  private shotsInCell = 0;
  private dropped = 0;
  private collisions = 0;
  private hiveContacts = 0;
  private wasTouchingHive = false;
  private crossedCenter = false;
  private violations: string[] = [];
  private startViolations: string[] = [];
  private maxHeld = 0;
  private g407 = { over: false, start: 0, longCounted: false, instances: 0, longInstances: 0, maxHeld: 0 };
  private queueSensors: { cfg: QueueSensorConfig; port: DistancePort; next: number }[] = [];
  private crash: string | null = null;
  private loopCount = 0;
  private lastLoopCountT = 0;
  private alliance: Alliance;
  private nextElementId = 1;

  private constructor(
    readonly robot: RobotConfig,
    readonly scenario: Scenario,
    private readonly opts: Required<SimOptions>,
  ) {
    this.rng = new Rng(scenario.seed);
    this.rngShots = this.rng.fork("shots");
    this.rngSensors = this.rng.fork("sensors");
    this.rngField = this.rng.fork("field");
    this.rngCode = this.rng.fork("code");
    this.alliance = scenario.start.alliance;
    this.open = opts.environment === "open";
    this.autoS = this.open ? opts.maxS : AUTO_S;
    this.endS = this.open ? opts.maxS + 1 : END_S;
    this.camNoise = { rangeNoise: scenario.camera.rangeNoise, angleNoiseDeg: scenario.camera.angleNoiseDeg, dropout: scenario.camera.dropout, extraLatency: scenario.camera.extraLatencyS };
    this.hives = {
      red: { alliance: "red", upCell: scenario.hiveUp.red, tilt: restTilt(scenario.hiveUp.red), tipping: null, tips: [] },
      blue: { alliance: "blue", upCell: scenario.hiveUp.blue, tilt: restTilt(scenario.hiveUp.blue), tipping: null, tips: [] },
    };
  }

  static async create(robot: RobotConfig, scenario: Scenario, opts: SimOptions = {}): Promise<Simulation> {
    await initPhysics();
    const s = new Simulation(robot, scenario, {
      dt: opts.dt ?? 0.002,
      driveSubsteps: opts.driveSubsteps ?? 4,
      record: opts.record ?? true,
      samplePeriod: opts.samplePeriod ?? 0.02,
      stopGraceS: opts.stopGraceS ?? 0.5,
      environment: opts.environment ?? "match",
      maxS: opts.maxS ?? 300,
      camera: opts.camera ?? "fast",
      recordFramesFps: opts.recordFramesFps ?? 5,
      hiveContact: opts.hiveContact ?? "physics",
    });
    s.build();
    return s;
  }

  // =============================================================================== construction

  private build(): void {
    const r = this.robot;
    const sc = this.scenario;
    this.physics = new PhysicsWorld(this.opts.dt, !this.open);
    this.battery = new Battery(sc.batteryV, r.battery.internalOhm);
    for (const [name, h] of Object.entries(r.hubs)) {
      const hub = newHub(name, h.transactionMs / 1000);
      this.hubs.set(name, hub);
      // each hub is also a LynxModule / voltage sensor in the hardware map
      this.ports.set(name === "control" ? "Control Hub" : name === "expansion" ? "Expansion Hub 2" : name, { kind: "voltage", name, hub });
    }
    const hub = (n: string) => this.hubs.get(n)!;
    const variation = (name: string) => sc.motorVariation[name];

    // drivetrain
    const built = buildDrive(
      r,
      (key, name, ticks, rpm) => {
        const w = r.drivetrain.wheels[key];
        const port = newMotorPort(name, hub(w.hub), w.port, ticks, rpm);
        this.ports.set(name, port);
        return port;
      },
      variation,
      sc.frictionScale,
    );
    this.drive = built.drive;
    this.wheels = built.wheels;
    for (const w of this.wheels) this.motorUnits.set(w.motor.port.name, w.motor);
    const L = m(r.lengthIn);
    const W = m(r.widthIn);
    const yawInertia = yawInertiaOf(r);

    // other motors
    const launcherMotors = new Set((r.launchers ?? []).map((l) => l.motor.name));
    for (const mc of r.motors ?? []) {
      const ms = motorSpec(mc.model);
      const port = newMotorPort(mc.name, hub(mc.hub), mc.port, ms.ticksPerRev, ms.freeRpm);
      this.ports.set(mc.name, port);
      const unit = new MotorUnit(port, ms, motorScales(mc.calib, variation(mc.name)));
      this.motorUnits.set(mc.name, unit);
      if (!launcherMotors.has(mc.name)) this.freeMotors.push({ unit, omega: 0, inertia: 2e-4 + ms.reflectedInertia });
    }
    for (const s of r.servos ?? []) {
      const port = newServoPort(s.name, hub(s.hub), s.port, s.fullTravelS, 0.5);
      this.ports.set(s.name, port);
      this.servos.push(port);
    }
    for (const c of r.crservos ?? []) this.ports.set(c.name, { kind: "crservo", name: c.name, hub: hub(c.hub), port: c.port, power: 0 });
    for (const d of r.digital ?? []) this.ports.set(d.name, { kind: "digital", name: d.name, hub: hub(d.hub), mode: "INPUT", state: false });
    for (const q of r.queueSensors ?? []) {
      const port: DistancePort = { kind: "distance", name: q.name, hub: hub(q.hub), distanceMm: q.emptyIn * 25.4 };
      this.ports.set(q.name, port);
      this.queueSensors.push({ cfg: q, port, next: 0 });
    }
    for (const l of r.launchers ?? []) {
      const gate = this.ports.get(l.gate.servo.name) as ServoPort;
      // gates start where the robot was set up: assume closed (first value of the closed side)
      this.launchers.push(new Launcher(l, this.motorUnits.get(l.motor.name)!, gate, sc.launcherSpreadScale, sc.launcherEfficiencyScale));
    }
    if (r.imu) {
      this.imu = { kind: "imu", name: r.imu.name, hub: hub(r.imu.hub), yaw: 0, pitch: 0, roll: 0, yawRate: 0, yawZero: 0, drift: 0, initialized: false };
      this.ports.set(r.imu.name, this.imu);
    }
    if (r.pinpoint) {
      const pp: PinpointPort = {
        kind: "pinpoint", name: r.pinpoint.name, hub: hub(r.pinpoint.hub), x: 0, y: 0, h: 0, vx: 0, vy: 0, vh: 0, encX: 0, encY: 0,
        offsetX: 0, offsetY: 0, ticksPerMm: 19.89436789, dirX: 1, dirY: 1, yawScalar: 1, pendingSet: null, pendingReset: false, status: "READY",
      };
      this.ports.set(pp.name, pp);
      this.pinpoint = { port: pp, est: { x: 0, y: 0, h: 0 }, prev: { x: 0, y: 0, h: 0 } };
    }
    for (const c of r.cameras ?? []) {
      const port: CameraPort = { kind: "camera", name: c.name, width: c.width, height: c.height, streaming: false, detections: [], frameSeq: 0, consumedSeq: 0, aprilTagEnabled: false, framePeriod: 1 / c.fps };
      this.ports.set(c.name, port);
      this.cameras.push({ cfg: c, port, nextFrame: 0, pending: [], faithful: null, nextRecordedImage: 0 });
    }

    // robot body at the start pose
    const start = this.startPose();
    const prisms = r.shape?.prisms.map((p) => ({ zLo: m(p.zLoIn), zHi: m(p.zHiIn), poly: p.polyIn.map(([x, y]) => [m(x), m(y)] as [number, number]) }));
    this.robotBody = this.physics.addRobot(start.x, start.y, start.h, L, W, m(r.heightIn), r.massKg, yawInertia, prisms);
    if (this.imu) this.imu.yaw = 0; // the IMU's yaw is relative to its power-on orientation

    if (!this.open) {
      this.stageElements();
      this.checkStart();
    }
    this.event(-Infinity, "init", { alliance: this.alliance });
  }

  /**
   * Start pose (m, rad) including placement error. `xIn: "wall"` places the robot flush against
   * its alliance wall, `yIn: "wall"` against the end wall behind its own HIVE's raised cell, at its
   * final heading (heading error included), as the drive team pushes it against the wall (G304.C):
   * the part of the placement error normal to that wall does not apply.
   */
  startPose(): { x: number; y: number; h: number } {
    if (this.startPoseCache) return this.startPoseCache;
    this.startPoseCache = placeStart(this.scenario.start, this.scenario.startError, this.robot, { red: this.hives.red.upCell, blue: this.hives.blue.upCell }, this.open);
    return this.startPoseCache;
  }
  private startPoseCache: { x: number; y: number; h: number } | null = null;

  private newElement(kind: ElementKind, state: ElementState): Element {
    const el: Element = { id: this.nextElementId++, kind, state, body: null, cell: null, holder: null, readyAt: -Infinity, track: { t: [], p: [] }, lastRec: null, hiddenSince: null };
    this.elements.set(el.id, el);
    return el;
  }

  /** Field setup per manual 10.3.1. */
  private stageElements(): void {
    const IN = 0.0254;
    const pr = (ELEMENT.pollen.diaIn / 2) * IN;
    // 4 POLLEN in each FLOWER: stacked in the flower column (not reachable by our model's intake;
    // they sit in the flower's retrieval stack). Modelled as staged (not physical) for now.
    for (let i = 0; i < FLOWER.positions.length; i++) for (let k = 0; k < 4; k++) this.newElement("pollen", "staged");
    // 4 POLLEN in each GARDEN, in a line from the corner nearest the alliance area, touching the wall
    for (const a of ["red", "blue"] as Alliance[]) {
      const g = ZONES.garden[a];
      for (let k = 0; k < 4; k++) {
        const el = this.newElement("pollen", "field");
        const x = a === "red" ? (g.xMin + ELEMENT.pollen.diaIn * (k + 0.5)) * IN : (g.xMax - ELEMENT.pollen.diaIn * (k + 0.5)) * IN;
        const y = a === "red" ? -m(FIELD.halfIn) + pr : m(FIELD.halfIn) - pr;
        el.body = this.physics.addBall(el.id, "pollen", x, y, pr).body;
      }
    }
    // 3 NECTAR in each up-facing CELL
    for (const a of ["red", "blue"] as Alliance[]) {
      for (let k = 0; k < 3; k++) {
        const el = this.newElement(a === "red" ? "nectarRed" : "nectarBlue", "cell");
        el.cell = { alliance: a, side: this.hives[a].upCell };
      }
    }
    // 4 POLLEN preloaded in our robot (control limit allows 4)
    const pollenLauncher = this.launchers.find((l) => l.cfg.element === "pollen");
    for (let k = 0; k < 4; k++) {
      const el = this.newElement("pollen", "held");
      el.holder = pollenLauncher?.cfg.name ?? "storage";
    }
    // 5 NECTAR per alliance staged in the alliance area (enter after tips; not on the field in AUTO)
    for (const a of ["red", "blue"] as Alliance[]) for (let k = 0; k < 5; k++) this.newElement(a === "red" ? "nectarRed" : "nectarBlue", "staged");
    for (const x of this.scenario.extraElements ?? []) {
      const el = this.newElement(x.kind, "field");
      el.body = this.physics.addBall(el.id, x.kind, m(x.xIn), m(x.yIn), (ELEMENT[x.kind].diaIn / 2) * 0.0254).body;
    }
  }

  /** G304 starting-configuration checks. */
  private checkStart(): void {
    const r = this.robot;
    const p = this.robotBody.translation();
    const h = yawOf(this.robotBody.rotation());
    const fp = robotFootprint(r, p.x / 0.0254, p.y / 0.0254, h);
    const v: string[] = [];
    if (Math.max(r.lengthIn, r.widthIn, r.heightIn) > ROBOT_RULES.startCubeIn + 1e-9) v.push("G304.F: robot exceeds the 18 in starting cube");
    const own = this.alliance === "red" ? fp.every((q) => q.x <= 0) : fp.every((q) => q.x >= 0);
    if (!own) v.push("G304.A: robot not fully on its own alliance side");
    const half = FIELD.halfIn;
    if (fp.some((q) => Math.abs(q.x) > half + 0.01 || Math.abs(q.y) > half + 0.01)) v.push("G304.A: robot outside the field perimeter");
    if (!this.touchingWall()) v.push("G304.C: robot not touching the field perimeter wall");
    if (polyOverlapsRect(fp, ZONES.loading[this.alliance])) v.push("G304.E: robot starts in the LOADING ZONE");
    for (let i = 0; i < FLOWER.positions.length; i++) {
      const a = flowerAxis(i);
      if (distPointPoly(a.x, a.y, fp) < FLOWER.footprintRadiusIn) v.push("G304.D: robot contacts a FLOWER");
    }
    this.startViolations = v;
  }

  // =============================================================================== Host

  time(): number {
    return this.tCode;
  }

  get started(): boolean {
    return this.tCode >= this.tStart;
  }

  get stopRequested(): boolean {
    return this.tCode >= this.tStart + this.autoS;
  }

  charge(seconds: number): void {
    this.tCode += seconds;
    if (this.stopRequested && this.tCode > this.tStart + this.autoS + this.opts.stopGraceS)
      throw new OpModeStopped("robot code did not stop within the grace period after AUTO ended");
    this.advance(this.tCode);
  }

  /** INIT code finished: the START press comes initWaitS later. Idempotent. */
  markInitDone(): void {
    if (this.tInitDone !== null) return;
    this.tInitDone = this.tCode;
    this.tStart = this.tCode + this.scenario.initWaitS;
    this.event(this.tCode, "init_done");
  }

  waitForStart(): void {
    if (this.started) return;
    this.markInitDone();
    while (this.tCode < this.tStart) this.charge(Math.min(0.01, this.tStart - this.tCode));
  }

  sleep(seconds: number): void {
    let left = seconds;
    while (left > 1e-12 && !this.stopRequested) {
      const c = Math.min(left, 0.005);
      this.charge(c);
      left -= c;
    }
    if (this.stopRequested) this.charge(this.costs.check);
  }

  device(name: string): DevicePort | undefined {
    return this.ports.get(name);
  }

  devices(): Iterable<[string, DevicePort]> {
    return this.ports.entries();
  }

  telemetry(frame: TelemetryFrame): void {
    this.telemetryFrames.push({ t: this.mt(frame.t), lines: frame.lines });
  }

  log(level: string, msg: string): void {
    this.logs.push({ t: this.mt(this.tCode), level, msg });
  }

  random(): number {
    return this.rngCode.next();
  }

  /** Counts main-loop iterations (during AUTO only) for the loop-rate metric. */
  noteLoop(): void {
    if (this.started && !this.stopRequested) this.loopCount++;
  }

  // =============================================================================== match control

  /** Match time (0 = START). Before START is known, times are relative to the INIT-done estimate. */
  private mt(t: number): number {
    return Number.isFinite(this.tStart) ? t - this.tStart : t - (this.tInitDone ?? 0) - this.scenario.initWaitS;
  }

  /** Called when the OpMode's code returns or is stopped. */
  codeFinished(error: unknown): void {
    if (error && !(error instanceof OpModeStopped)) this.crash = error instanceof Error ? `${error.name}: ${error.message}\n${error.stack ?? ""}` : String(error);
    if (!Number.isFinite(this.tStart)) {
      // the OpMode ended during INIT: the match still starts
      this.tInitDone = this.tCode;
      this.tStart = this.tCode + this.scenario.initWaitS;
    }
    this.codeEnded = true;
    this.tCodeEnded = this.tCode;
    this.event(this.tCode, this.crash ? "crash" : "opmode_end", this.crash ? { message: this.crash.split("\n")[0] } : {});
    this.stopActuators();
  }

  private stopActuators(): void {
    for (const p of this.ports.values()) {
      if (p.kind === "motor") {
        p.power = 0;
        p.velocityCommand = false;
        p.velocityTarget = 0;
      } else if (p.kind === "crservo") p.power = 0;
    }
  }

  /** Runs physics to the end of the AUTO->TELEOP transition (open environment: shortly after the code ends). */
  finishMatch(): void {
    const end = this.open ? Math.min(this.tStart + this.endS, Math.max(this.tCode, this.tStart) + 0.5) : this.tStart + END_S;
    if (this.tCode < end) this.tCode = end;
    this.advance(end);
  }

  // =============================================================================== physics loop

  private advance(target: number): void {
    const h = this.opts.dt;
    while (this.tPhys + h <= target + 1e-12) this.step(h);
  }

  private step(h: number): void {
    const t = this.tPhys + h;
    const matchT = t - this.tStart;
    // AUTO over: the SDK stops the OpMode; actuators go to zero power
    if (matchT >= this.autoS && !this.autoSnapshot) {
      this.autoSnapshot = this.assessAuto();
      this.stopActuators();
      this.event(t, "auto_end", { leave: this.autoSnapshot.leave, park: this.autoSnapshot.park, held: this.autoSnapshot.held });
    }
    const afterAuto = matchT >= this.autoS;
    if (afterAuto) this.stopActuators();

    for (const s of this.servos) stepServo(s, h);

    // drivetrain (robot frame)
    const body = this.robotBody;
    const lv = body.linvel();
    const yaw = yawOf(body.rotation());
    const c = Math.cos(yaw);
    const s = Math.sin(yaw);
    const v = { vx: c * lv.x + s * lv.y, vy: -s * lv.x + c * lv.y, w: body.angvel().z };
    const sub = this.opts.driveSubsteps;
    for (let k = 0; k < sub; k++) this.drive.step(v, this.battery.voltage, h / sub);
    body.setLinvel({ x: c * v.vx - s * v.vy, y: s * v.vx + c * v.vy, z: 0 }, true);
    body.setAngvel({ x: 0, y: 0, z: v.w }, true);

    // other rotors
    for (const l of this.launchers) l.stepRotor(this.battery.voltage, h);
    for (const fm of this.freeMotors) {
      const tau = fm.unit.torque(fm.omega, this.battery.voltage, h);
      fm.omega += (tau / fm.inertia) * h;
      fm.unit.integrate(fm.omega, h);
    }
    let current = 0;
    for (const u of this.motorUnits.values()) current += u.batteryCurrent;
    this.battery.update(Math.max(0, current), h);
    for (const hub of this.hubs.values()) hub.voltage = this.battery.voltage;

    this.physics.step();
    this.tPhys = t;

    this.updateSensors(h);
    if (Number.isFinite(this.tStart) && matchT >= 0 && !afterAuto) this.stepMechanisms(h);
    this.stepProjectiles(h);
    if (!this.open) {
      if (Number.isFinite(this.tStart) && matchT >= 0) this.stepPartner(t, matchT);
      this.stepHives(t);
      this.stepRules(t, matchT);
    }
    if (this.opts.record && t >= this.nextSample) {
      this.sample(t);
      this.nextSample = t + this.opts.samplePeriod;
    }
  }

  private updateSensors(h: number): void {
    const body = this.robotBody;
    const p = body.translation();
    const yaw = yawOf(body.rotation());
    if (this.imu) {
      const drift = ((this.scenario.imuDriftDegPerMin * Math.PI) / 180 / 60) * h;
      this.imu.drift += drift;
      this.imu.yaw = wrapAngle(yaw - this.startYaw());
      this.imu.yawRate = body.angvel().z;
    }
    if (this.pinpoint) this.updatePinpoint(h, p.x, p.y, yaw);
    for (const q of this.queueSensors) {
      if (this.tPhys < q.next) continue;
      q.next = this.tPhys + (q.cfg.periodS ?? 0.033);
      const n = this.heldBy(q.cfg.watches).length;
      const inches = Math.max(1, q.cfg.emptyIn - n * q.cfg.pitchIn + this.rngSensors.gauss() * (q.cfg.noiseIn ?? 0.15));
      q.port.distanceMm = inches * 25.4;
    }
    if (!this.open) for (const cam of this.cameras) this.updateCamera(cam, p.x, p.y, yaw);
  }

  private startYawCache: number | null = null;
  private startYaw(): number {
    if (this.startYawCache === null) this.startYawCache = this.startPose().h;
    return this.startYawCache;
  }

  private updatePinpoint(h: number, x: number, y: number, yaw: number): void {
    const pp = this.pinpoint!;
    const port = pp.port;
    // motion since the last step, in the robot frame
    const dx = x - pp.prev.x;
    const dy = y - pp.prev.y;
    const dh = wrapAngle(yaw - pp.prev.h);
    pp.prev = { x, y, h: yaw };
    const c = Math.cos(yaw);
    const s = Math.sin(yaw);
    const fwd = (c * dx + s * dy) * (1 + this.scenario.odometryScaleError.x);
    const lat = (-s * dx + c * dy) * (1 + this.scenario.odometryScaleError.y);
    if (port.pendingReset) {
      pp.est = { x: 0, y: 0, h: 0 };
      port.pendingReset = false;
    }
    if (port.pendingSet) {
      pp.est = { x: port.pendingSet.x / 1000, y: port.pendingSet.y / 1000, h: port.pendingSet.h };
      port.pendingSet = null;
    }
    const e = pp.est;
    const eh = e.h + dh * port.yawScalar;
    const mid = e.h + (dh * port.yawScalar) / 2;
    const ex = Math.cos(mid) * fwd - Math.sin(mid) * lat;
    const ey = Math.sin(mid) * fwd + Math.cos(mid) * lat;
    e.x += ex;
    e.y += ey;
    e.h = wrapAngle(eh);
    port.x = e.x * 1000;
    port.y = e.y * 1000;
    port.h = e.h;
    // the device reports velocity in its own (field) coordinate frame, like its position
    port.vx = (ex / h) * 1000;
    port.vy = (ey / h) * 1000;
    port.vh = (dh * port.yawScalar) / h;
    port.encX += fwd * 1000 * port.ticksPerMm * port.dirX;
    port.encY += lat * 1000 * port.ticksPerMm * port.dirY;
  }

  private updateCamera(cam: Simulation["cameras"][number], x: number, y: number, yaw: number): void {
    const port = cam.port;
    const now = this.tPhys;
    // publish frames whose processing finished
    while (cam.pending.length && cam.pending[0]!.publishAt <= now) {
      const f = cam.pending.shift()!;
      port.detections = f.dets;
      port.frameSeq++;
    }
    const openAt = (port as any).openAt as number | undefined;
    if (!port.streaming || !port.aprilTagEnabled || openAt === undefined || now < openAt) return;
    if (now < cam.nextFrame) return;
    cam.nextFrame = now + port.framePeriod;
    const cp = cameraPose(cam.cfg, x, y, yaw);
    const frames = this.cellFrames();
    const tags = frames.flatMap((f) => f.tags);
    const v = this.robotBody.linvel();
    const motion = { vx: v.x, vy: v.y, yawRate: this.robotBody.angvel().z };
    this.cameraStats.frames++;
    let dets: CameraDetection[];
    let image: string | undefined;
    if (this.opts.camera === "faithful") {
      this.rngShadow ??= this.rng.fork("shadow-fast");
      const shadow = detectTags(cam.cfg, port, cp, tags, this.camNoise, this.rngShadow, now, motion, this.lineBlocker(frames.map(cellBox)), port.decimation ?? 2);
      if (shadow.length) this.cameraStats.shadowFastWithTags++;
      this.cameraStats.shadowFastDetections += shadow.length;
      // render only when some tag could be in the picture (generous limits: the detector decides)
      if (anyTagInView(cam.cfg, port.width, port.height, cp, tags)) {
        cam.faithful ??= new FaithfulCamera(
          { physics: this.physics, ownRobot: this.robotBody, elements: () => [...this.elements.values()].filter((e) => e.body), cells: () => this.cellFrames() },
          cam.cfg,
        );
        const t0 = performance.now();
        const f = cam.faithful.capture(port.width, port.height, x, y, yaw, motion, this.faithfulSensor(), now, port.decimation ?? 2);
        this.cameraStats.renderMs += performance.now() - t0;
        this.cameraStats.rendered++;
        dets = f.dets;
        const fps = this.opts.recordFramesFps ?? 5;
        if (this.opts.record && fps > 0 && now >= cam.nextRecordedImage) {
          cam.nextRecordedImage = now + 1 / fps;
          image = Buffer.from(encodeGrayPng(halve(f.image, f.width, f.height), f.width >> 1, f.height >> 1)).toString("base64");
        }
      } else dets = [];
    } else dets = detectTags(cam.cfg, port, cp, tags, this.camNoise, this.rngSensors, now, motion, this.lineBlocker(frames.map(cellBox)), port.decimation ?? 2);
    if (dets.length) this.cameraStats.withTags++;
    this.cameraStats.detections += dets.length;
    cam.pending.push({ publishAt: now + cam.cfg.latencyMs / 1000 + this.camNoise.extraLatency, dets, t: now });
    if (this.opts.record && this.camFrames.length < 5000)
      this.camFrames.push({
        image,
        t: this.mt(now),
        cam: cam.cfg.name,
        pose: [cp.pos.x, cp.pos.y, cp.pos.z, cp.fwd.x, cp.fwd.y, cp.fwd.z],
        tags: dets.map((d) => ({ id: d.id, cx: d.cx, cy: d.cy, corners: d.corners.flat(), range: d.range })),
        width: port.width,
        height: port.height,
        hfovDeg: (2 * Math.atan(cam.cfg.width / 2 / cam.cfg.fx) * 180) / Math.PI,
      });
  }

  /** The four CELLs at the HIVEs' current tilts. */
  private cellFrames(): CellFrame[] {
    return (["red", "blue"] as Alliance[]).flatMap((a) => (["audience", "far"] as CellSide[]).map((sd) => cellFrame(a, sd, this.hives[a].tilt)));
  }

  private faithfulSensorCache: { lightingGain: number; pixelNoise: number; gauss: () => number } | null = null;
  private faithfulSensor() {
    if (!this.faithfulSensorCache) {
      const rng = this.rng.fork("camera-pixels");
      this.faithfulSensorCache = { lightingGain: this.scenario.camera.lightingGain ?? 1, pixelNoise: this.scenario.camera.pixelNoise ?? 2, gauss: () => rng.gauss() };
    }
    return this.faithfulSensorCache;
  }

  /**
   * Line-of-sight test for the camera: field structures and elements (Rapier colliders, not the
   * robot itself) and the HIVE cells (boxes; a tag's own cell does not hide it).
   */
  private lineBlocker(boxes: ReturnType<typeof cellBox>[]): LineBlocked {
    return lineBlocker(this.physics, this.robotBody, boxes);
  }

  // =============================================================================== mechanisms

  /** Elements waiting in a launcher's queue (past the sorter). */
  private heldBy(holder: string): Element[] {
    const out: Element[] = [];
    for (const e of this.elements.values()) if (e.state === "held" && e.holder === holder && e.readyAt <= this.tPhys) out.push(e);
    return out;
  }

  /** Elements on their way to, or in, a launcher's queue. */
  private routedTo(holder: string): number {
    let n = 0;
    for (const e of this.elements.values()) if (e.state === "held" && e.holder === holder) n++;
    return n;
  }

  private heldCount(): number {
    let n = 0;
    for (const e of this.elements.values()) if (e.state === "held") n++;
    return n;
  }

  private stepMechanisms(h: number): void {
    const body = this.robotBody;
    const p = body.translation();
    const yaw = yawOf(body.rotation());
    const lv = body.linvel();
    for (const l of this.launchers) {
      const queue = this.heldBy(l.cfg.name);
      const shot = l.stepFeed(queue.length > 0, h, this.rngShots);
      if (!shot) continue;
      const el = queue[0]!;
      if (shot === "dropped") {
        this.dropped++;
        const fx = p.x + Math.cos(yaw) * m(this.robot.lengthIn / 2 + 2);
        const fy = p.y + Math.sin(yaw) * m(this.robot.lengthIn / 2 + 2);
        this.releaseToField(el, fx, fy, m(4), Math.cos(yaw) * 0.3, Math.sin(yaw) * 0.3, 0);
        this.event(this.tPhys, "drop", { element: el.kind, launcher: l.cfg.name });
        continue;
      }
      // launch
      const c = Math.cos(yaw);
      const s = Math.sin(yaw);
      const ex = p.x + shot.ex * c - shot.ey * s;
      const ey = p.y + shot.ex * s + shot.ey * c;
      const dir = yaw + shot.yaw;
      const horiz = shot.speed * Math.cos(shot.elevation);
      const vel = { x: horiz * Math.cos(dir) + lv.x, y: horiz * Math.sin(dir) + lv.y, z: shot.speed * Math.sin(shot.elevation) };
      el.state = "flight";
      el.holder = null;
      this.hide(el, this.tPhys);
      const pr = makeProjectile(el.id, el.kind, { x: ex, y: ey, z: shot.ez }, vel, this.tPhys, l.cfg.name, launchSpin(dir, shot.backspin, shot.sidespin));
      this.projectiles.push(pr);
      this.shotsFired++;
      this.launches.push({ launcher: l.cfg.name, surface: shot.surface, x: ex, y: ey, z: shot.ez, heading: yaw, vx: lv.x, vy: lv.y });
      this.shots.push({ id: el.id, t: this.mt(this.tPhys), launcher: l.cfg.name, element: el.kind, path: [], result: "flying" });
      this.event(this.tPhys, "shot", { element: el.kind, launcher: l.cfg.name, speed: round3(shot.speed), flywheelTps: Math.round(l.omega * l.motor.ticksPerRad * l.cfg.launchSign) });
    }
    this.stepIntake(h, p.x, p.y, yaw);
  }

  private stepIntake(h: number, x: number, y: number, yaw: number): void {
    const ic = this.robot.intake;
    if (!ic) return;
    // intake runs if the average "in" power is above the threshold
    let power = 0;
    for (const im of ic.motors) {
      const port = this.ports.get(im.name) as MotorPort;
      power += port.appliedDuty * im.inSign;
    }
    power /= ic.motors.length;
    if (power < ic.minPower) {
      this.intake.capturing.clear();
      return;
    }
    const c = Math.cos(yaw);
    const s = Math.sin(yaw);
    const z = ic.zone;
    for (const el of this.elements.values()) {
      if (el.state !== "field" || !el.body) continue;
      const bp = el.body.translation();
      const rx = (bp.x - x) * c + (bp.y - y) * s;
      const ry = -(bp.x - x) * s + (bp.y - y) * c;
      const inZone = rx >= m(z.xMinIn) && rx <= m(z.xMaxIn) && ry >= m(z.yMinIn) && ry <= m(z.yMaxIn) && bp.z < m(6);
      if (!inZone) {
        this.intake.capturing.delete(el.id);
        continue;
      }
      const since = (this.intake.capturing.get(el.id) ?? 0) + h;
      this.intake.capturing.set(el.id, since);
      if (since < ic.captureTimeS) continue;
      this.intake.capturing.delete(el.id);
      const isPollen = el.kind === "pollen";
      const route = isPollen ? ic.routes.pollen : ic.routes.nectar;
      if (!route) continue;
      const ok = this.rngField.next() < ic.successProb * this.scenario.intakeSuccessScale;
      if (!ok) {
        // failed grab: the element is pushed away from the robot a little (the intake may face back)
        const away = z.xMinIn + z.xMaxIn >= 0 ? 1 : -1;
        el.body.applyImpulse({ x: away * c * 0.004, y: away * s * 0.004, z: 0 }, true);
        continue;
      }
      if (this.heldCount() >= this.robot.capacity) continue;
      // the route (a sorter slope) is full: the element stays at the intake
      const cap = isPollen ? ic.routeCapacity?.pollen : ic.routeCapacity?.nectar;
      if (cap !== undefined && this.routedTo(route) >= cap) continue;
      this.physics.removeBody(el.body);
      el.body = null;
      el.state = "held";
      el.holder = route;
      el.readyAt = this.tPhys + (ic.sortDelayS ?? 0);
      this.hide(el, this.tPhys);
      this.event(this.tPhys, "intake", { element: el.kind });
    }
  }

  private releaseToField(el: Element, x: number, y: number, z: number, vx: number, vy: number, vz: number): void {
    el.state = "field";
    el.holder = null;
    el.cell = null;
    el.body = this.physics.addBall(el.id, el.kind, x, y, z, vx, vy, vz).body;
    this.unhide(el, this.tPhys);
  }

  private stepProjectiles(h: number): void {
    if (!this.projectiles.length) return;
    if (this.opts.hiveContact === "opening") return this.stepProjectilesOpening(h);
    const keep: Projectile[] = [];
    for (const pr of this.projectiles) {
      const el = this.elements.get(pr.id)!;
      const rec = this.shots.find((s) => s.id === pr.id)!;
      const done = pr.episode ? this.stepEpisode(pr, el, rec) : this.stepFlight(pr, el, rec, h);
      if (this.opts.record && (rec.path.length === 0 || this.tPhys - pr.launchedAt >= (rec.path.length / 3) * 0.01)) {
        const q = pr.episode ? pr.episode.world.ball.pos : pr.pos;
        rec.path.push(Math.round(q.x * 1000), Math.round(q.y * 1000), Math.round(q.z * 1000));
      }
      if (!done && this.tPhys - pr.launchedAt > 9) {
        if (rec.result === "flying") rec.result = "miss";
        el.state = "out";
        continue;
      }
      if (!done) keep.push(pr);
    }
    this.projectiles = keep;
  }

  /** Free flight of a projectile for one physics step; hands it to the CELL physics near a CELL. True when it is done (landed, out). */
  private stepFlight(pr: Projectile, el: Element, rec: ShotRecord, h: number): boolean {
    const n = 2;
    for (let k = 0; k < n; k++) {
      const prev = stepProjectile(pr, h / n);
      const cells = this.cellRefs();
      if (nearCells(cells, pr.pos, ZONE_MARGIN)) {
        this.startEpisode(pr, el, this.tPhys - h + ((k + 1) * h) / n);
        return this.stepEpisode(pr, el, rec);
      }
      const half = m(FIELD.halfIn);
      if (Math.abs(pr.pos.x) > half || Math.abs(pr.pos.y) > half) {
        if (pr.pos.z > m(FIELD.wallHeightIn)) {
          if (rec.result === "flying") rec.result = "out";
          el.state = "out";
          this.event(this.tPhys, "out", { element: el.kind, shot: pr.id });
        } else {
          if (rec.result === "flying") rec.result = "miss";
          this.releaseToField(el, clampAbs(prev.x, half - pr.radius), clampAbs(prev.y, half - pr.radius), Math.max(prev.z, pr.radius), -pr.vel.x * 0.3, -pr.vel.y * 0.3, pr.vel.z);
        }
        return true;
      }
      if (pr.pos.z <= pr.radius) {
        if (rec.result === "flying") rec.result = "miss";
        this.releaseToField(el, pr.pos.x, pr.pos.y, pr.radius, pr.vel.x * 0.6, pr.vel.y * 0.6, Math.abs(pr.vel.z) * 0.4);
        this.event(this.tPhys, "land", { element: el.kind, shot: pr.id });
        return true;
      }
    }
    return false;
  }

  private cellRefsCache: { red: number; blue: number; refs: CellRef[] } | null = null;

  /** Every CELL of both HIVEs at their tilts now (field frame). */
  private cellRefs(): CellRef[] {
    const c = this.cellRefsCache;
    if (c && c.red === this.hives.red.tilt && c.blue === this.hives.blue.tilt) return c.refs;
    const refs: CellRef[] = [];
    for (const a of ["red", "blue"] as Alliance[])
      for (const side of ["audience", "far"] as CellSide[]) refs.push({ alliance: a, side, key: cellKey(a, side), frame: cellFrame(a, side, this.hives[a].tilt) });
    this.cellRefsCache = { red: this.hives.red.tilt, blue: this.hives.blue.tilt, refs };
    return refs;
  }

  /** The balls resting in each CELL, packed as gravity would place them (same order as `ids`). */
  private restingBalls(): { balls: RestingBall[]; ids: number[] } {
    const balls: RestingBall[] = [];
    const ids: number[] = [];
    for (const a of ["red", "blue"] as Alliance[])
      for (const side of ["audience", "far"] as CellSide[]) {
        const inCell = [...this.elements.values()].filter((e) => e.state === "cell" && e.cell?.alliance === a && e.cell.side === side).sort((p, q) => p.id - q.id);
        if (!inCell.length) continue;
        const frame = cellFrame(a, side, this.hives[a].tilt);
        const pos = packCell(frame, inCell.map((e) => hiveBallSpec(ballKindOf(e.kind)).radius));
        inCell.forEach((e, i) => {
          balls.push({ alliance: a, side, kind: ballKindOf(e.kind), pos: pos[i]! });
          ids.push(e.id);
        });
      }
    return { balls, ids };
  }

  private episodeResting = new WeakMap<CellEpisode, number[]>();

  /** Hands a projectile to the CELL contact physics (the CELLs and the balls in them). */
  private startEpisode(pr: Projectile, el: Element, t0: number): void {
    const { balls, ids } = this.restingBalls();
    const scene = cellScene({ tilts: { red: this.hives.red.tilt, blue: this.hives.blue.tilt }, resting: balls });
    const up = this.hives[this.alliance].upCell;
    const target = scene.cells.find((c) => c.key === cellKey(this.alliance, up)) ?? null;
    const ep = new CellEpisode(hiveBallSpec(ballKindOf(pr.kind)), { pos: { ...pr.pos }, vel: { ...pr.vel }, spin: { ...pr.spin } }, scene, target, t0, ZONE_MARGIN + 0.04);
    ep.onEnter = (cell, speed) => this.impact(cell.alliance, cell.side, el.kind, speed);
    this.episodeResting.set(ep, ids);
    pr.episode = ep;
  }

  /** Advances a projectile at the HIVE; true when it is done (it settled in a CELL). */
  private stepEpisode(pr: Projectile, el: Element, rec: ShotRecord): boolean {
    const ep = pr.episode!;
    const end = ep.advanceTo(this.tPhys);
    if (!end) return false;
    this.settleResting(ep);
    pr.episode = null;
    pr.pos = { ...ep.world.ball.pos };
    const v = end.verdict;
    const arrival = ep.watch.arrival;
    const spinInfo = arrival ? { backspinRpm: Math.round(arrival.spin.backspinRpm), sidespinRpm: Math.round(arrival.spin.sidespinRpm) } : {};
    if (end.kind === "scored") {
      const c = v!.cell;
      const hv = this.hives[c.alliance];
      const speed = ep.watch.entrySpeed ?? 0;
      if (hv.tipping || hv.upCell !== c.side) {
        // it came to rest in a CELL that is tipping or down: it pours out with the rest
        rec.result = "hive";
        const f = c.frame;
        this.releaseToField(el, f.floorCenterAtOpening.x, f.floorCenterAtOpening.y, f.floorCenterAtOpening.z - 0.05, f.along.x * 0.5, f.along.y * 0.5, -0.5);
        return true;
      }
      el.state = "cell";
      el.cell = { alliance: c.alliance, side: c.side };
      rec.result = "cell";
      rec.cell = `${c.alliance}-${c.side}`;
      if (c.alliance === this.alliance) this.shotsInCell++;
      this.event(this.tPhys, "cell", { element: el.kind, alliance: c.alliance, cell: c.side, shot: pr.id, speed: Math.round(speed * 100) / 100, ...spinInfo });
      return true;
    }
    // left the CELLs: back to free flight
    pr.pos = { ...end.state.pos };
    pr.vel = { ...end.state.vel };
    pr.spin = { ...end.state.spin };
    if (v) {
      const raised = this.hives[v.cell.alliance].upCell === v.cell.side;
      if (!raised) {
        // a lowered CELL, or the HIVE's outside
        if (rec.result === "flying") rec.result = "hive";
        this.event(this.tPhys, "hive_hit", { element: el.kind, alliance: v.cell.alliance, shot: pr.id });
      } else {
        // a ball can meet the HIVE more than once: keep what says most (it went in and came out)
        if (rec.result === "flying" || rec.result === "rim-out" || rec.result === "hive") rec.result = v.result === "bounced-out" ? "bounced-out" : "rim-out";
        this.event(this.tPhys, v.result === "bounced-out" ? "bounce_out" : "rim_out", { element: el.kind, alliance: v.cell.alliance, cell: v.cell.side, shot: pr.id, ...spinInfo });
      }
    }
    return false;
  }

  /** After an episode: resting balls it knocked out of their CELL become field balls. */
  private settleResting(ep: CellEpisode): void {
    const ids = this.episodeResting.get(ep) ?? [];
    const states = ep.restingStates();
    ids.forEach((id, i) => {
      const e = this.elements.get(id);
      const st = states[i];
      if (!e || !st || e.state !== "cell" || !e.cell) return;
      const frame = cellFrame(e.cell.alliance, e.cell.side, this.hives[e.cell.alliance].tilt);
      if (insideCell(frame, st.pos, hiveBallSpec(ballKindOf(e.kind)).radius)) return;
      this.releaseToField(e, st.pos.x, st.pos.y, Math.max(st.pos.z, 0.05), st.vel.x, st.vel.y, st.vel.z);
      this.event(this.tPhys, "knocked_out", { element: e.kind, alliance: e.cell?.alliance });
    });
  }

  /**
   * A ball just went into a CELL at this speed. Into the raised CELL of a HIVE that is not tipping,
   * its landing can knock the HIVE over (its own weight included, as if it stays).
   */
  private impact(a: Alliance, side: CellSide, kind: ElementKind, speedMs: number): void {
    const hv = this.hives[a];
    if (hv.tipping || hv.upCell !== side) return;
    const load = this.cellMass(a, side) + ELEMENT[kind].massKg;
    if (tips(this.tipModel, load, { massKg: ELEMENT[kind].massKg, speedMs })) this.startTip(a, this.tPhys);
  }

  /** The old HIVE rule (SimOptions.hiveContact = "opening"): any ball crossing a raised CELL's opening is in. */
  private stepProjectilesOpening(h: number): void {
    const keep: Projectile[] = [];
    for (const pr of this.projectiles) {
      const el = this.elements.get(pr.id)!;
      const rec = this.shots.find((s) => s.id === pr.id)!;
      let done = false;
      const n = 2;
      for (let k = 0; k < n && !done; k++) {
        const prev = stepProjectile(pr, h / n);
        // cell entry: any raised (up) cell of either hive, not while it is tipping
        for (const a of ["red", "blue"] as Alliance[]) {
          const hv = this.hives[a];
          if (hv.tipping) continue;
          const f = cellFrame(a, hv.upCell, hv.tilt);
          if (crossesOpening(f, prev, pr.pos, pr.radius)) {
            el.state = "cell";
            el.cell = { alliance: a, side: hv.upCell };
            rec.result = "cell";
            rec.cell = `${a}-${hv.upCell}`;
            if (a === this.alliance) this.shotsInCell++;
            const speed = Math.hypot(pr.vel.x, pr.vel.y, pr.vel.z);
            this.event(this.tPhys, "cell", { element: el.kind, alliance: a, cell: hv.upCell, shot: pr.id, speed: Math.round(speed * 100) / 100 });
            this.landed(a, el.kind, speed);
            done = true;
            break;
          }
          // hit the outside of a cell (either one): bounce off and fall
          for (const side of ["audience", "far"] as CellSide[]) {
            const box = cellBox(cellFrame(a, side, hv.tilt));
            if (pointInBox(pr.pos, box)) {
              rec.result = "hive";
              this.releaseToField(el, prev.x, prev.y, prev.z, -pr.vel.x * 0.25, -pr.vel.y * 0.25, pr.vel.z * 0.1);
              this.event(this.tPhys, "hive_hit", { element: el.kind, alliance: a, shot: pr.id });
              done = true;
              break;
            }
          }
          if (done) break;
        }
        if (done) break;
        const half = m(FIELD.halfIn);
        if (Math.abs(pr.pos.x) > half || Math.abs(pr.pos.y) > half) {
          if (pr.pos.z > m(FIELD.wallHeightIn)) {
            rec.result = "out";
            el.state = "out";
            this.event(this.tPhys, "out", { element: el.kind, shot: pr.id });
          } else {
            rec.result = "miss";
            this.releaseToField(el, clampAbs(prev.x, half - pr.radius), clampAbs(prev.y, half - pr.radius), Math.max(prev.z, pr.radius), -pr.vel.x * 0.3, -pr.vel.y * 0.3, pr.vel.z);
          }
          done = true;
        } else if (pr.pos.z <= pr.radius) {
          rec.result = "miss";
          this.releaseToField(el, pr.pos.x, pr.pos.y, pr.radius, pr.vel.x * 0.6, pr.vel.y * 0.6, Math.abs(pr.vel.z) * 0.4);
          this.event(this.tPhys, "land", { element: el.kind, shot: pr.id });
          done = true;
        }
      }
      if (this.opts.record && (rec.path.length === 0 || this.tPhys - pr.launchedAt >= (rec.path.length / 3) * 0.01)) rec.path.push(Math.round(pr.pos.x * 1000), Math.round(pr.pos.y * 1000), Math.round(pr.pos.z * 1000));
      if (!done && this.tPhys - pr.launchedAt > 5) {
        rec.result = "miss";
        done = true;
      }
      if (!done) keep.push(pr);
    }
    this.projectiles = keep;
  }

  // =============================================================================== hive

  /**
   * Test support: puts new elements straight into an alliance's up-facing cell (as if launched in)
   * or into the robot, so scoring and rule checks can be tested without depending on aim.
   */
  testInsert(kind: ElementKind, n: number, where: { cell: Alliance } | { field: { xIn: number; yIn: number } } | "robot", landingSpeedMs = 0): void {
    for (let k = 0; k < n; k++) {
      if (typeof where === "object" && "field" in where) {
        const el = this.newElement(kind, "field");
        el.body = this.physics.addBall(el.id, kind, m(where.field.xIn), m(where.field.yIn), (ELEMENT[kind].diaIn / 2) * 0.0254).body;
        continue;
      }
      const el = this.newElement(kind, where === "robot" ? "held" : "cell");
      if (where === "robot") el.holder = this.launchers.find((l) => l.cfg.element === (kind === "pollen" ? "pollen" : "nectar"))?.cfg.name ?? "storage";
      else {
        el.cell = { alliance: where.cell, side: this.hives[where.cell].upCell };
        if (landingSpeedMs > 0) this.landed(where.cell, kind, landingSpeedMs);
      }
    }
  }

  /**
   * Test support: launches an element from a field point (m) with this velocity and spin (rad/s),
   * as a shot of ours. Returns its id, for `testShotResult`.
   */
  testShoot(kind: ElementKind, pos: V3, vel: V3, spin: V3 = { x: 0, y: 0, z: 0 }): number {
    const el = this.newElement(kind, "flight");
    this.hide(el, this.tPhys);
    this.projectiles.push(makeProjectile(el.id, el.kind, pos, vel, this.tPhys, "test", spin));
    this.shotsFired++;
    this.shots.push({ id: el.id, t: this.mt(this.tPhys), launcher: "test", element: el.kind, path: [], result: "flying" });
    return el.id;
  }

  /** Test support: what became of a shot, and where its element is now. */
  testShotResult(id: number): { result: ShotRecord["result"]; state: string; cell: string | null } {
    const e = this.elements.get(id)!;
    return { result: this.shots.find((s) => s.id === id)!.result, state: e.state, cell: e.cell ? `${e.cell.alliance}-${e.cell.side}` : null };
  }

  /** Test support: takes n held elements out of the robot (as if it let go of them). */
  testRelease(n: number): void {
    for (const e of this.elements.values()) {
      if (n <= 0) break;
      if (e.state !== "held") continue;
      e.state = "out";
      e.holder = null;
      n--;
    }
  }

  /** Test support: takes everything out of an alliance's raised cell (e.g. the NECTAR it starts with). */
  testEmptyCell(a: Alliance): void {
    for (const e of this.elements.values()) if (e.state === "cell" && e.cell?.alliance === a && e.cell.side === this.hives[a].upCell) {
      e.state = "out";
      e.cell = null;
    }
  }

  /** Test support: elements the robot holds now. */
  testHeld(): number {
    return this.heldCount();
  }

  /** Test support: runs the field (not the robot code) up to a match time, e.g. into the transition. */
  testRunTo(matchS: number): void {
    const t = this.tStart + matchS;
    if (this.tCode < t) this.tCode = t;
    this.advance(t);
  }

  /** Which cell of an alliance's hive faces up, and whether it is tipping now. */
  hiveState(a: Alliance): { upCell: CellSide; tipping: boolean; tips: number } {
    const hv = this.hives[a];
    return { upCell: hv.upCell, tipping: hv.tipping !== null, tips: hv.tips.length };
  }

  cellMass(a: Alliance, side: CellSide): number {
    let kg = 0;
    for (const e of this.elements.values()) if (e.state === "cell" && e.cell?.alliance === a && e.cell.side === side) kg += ELEMENT[e.kind].massKg;
    return kg;
  }

  /** POLLEN of the partner's volleys delivered so far (one counter per volley). */
  private partnerDelivered: number[] = [];

  /** Alliance partner scoring into our HIVE (Scenario.partner): one POLLEN every 0.3 s per volley. */
  private stepPartner(t: number, matchT: number): void {
    const volleys = this.scenario.partner;
    if (!volleys?.length) return;
    const hv = this.hives[this.alliance];
    volleys.forEach((v, k) => {
      const done = this.partnerDelivered[k] ?? 0;
      if (done >= v.pollen || matchT < v.atS + done * 0.3) return;
      this.partnerDelivered[k] = done + 1;
      if (hv.tipping) {
        this.event(t, "partner_miss", { alliance: this.alliance, volley: k });
        return;
      }
      const el = this.newElement("pollen", "cell");
      el.cell = { alliance: this.alliance, side: hv.upCell };
      this.event(t, "partner_score", { alliance: this.alliance, cell: hv.upCell, volley: k });
      this.landed(this.alliance, "pollen", SHOT_SPEED_MS);
    });
  }

  private get tipModel(): TipModel {
    return { holdKg: this.scenario.tipMassKg, kickKg: this.scenario.tipKickKg ?? 0 };
  }

  private startTip(a: Alliance, t: number): void {
    const hv = this.hives[a];
    const newUp: CellSide = hv.upCell === "audience" ? "far" : "audience";
    hv.tipping = { start: t, from: hv.tilt, to: restTilt(newUp), newUp };
    this.event(t, "tip_start", { alliance: a });
  }

  /** A ball just landed in an alliance's raised cell at this speed: its landing can knock the HIVE over. */
  private landed(a: Alliance, kind: ElementKind, speedMs: number): void {
    const hv = this.hives[a];
    if (hv.tipping) return;
    if (tips(this.tipModel, this.cellMass(a, hv.upCell), { massKg: ELEMENT[kind].massKg, speedMs })) this.startTip(a, this.tPhys);
  }

  private stepHives(t: number): void {
    for (const a of ["red", "blue"] as Alliance[]) {
      const hv = this.hives[a];
      if (!hv.tipping) {
        if (tips(this.tipModel, this.cellMass(a, hv.upCell))) this.startTip(a, t);
        continue;
      }
      const k = Math.min(1, (t - hv.tipping.start) / HIVE.tipDurationS);
      // ease: slow release from the detent, faster swing, damped landing
      const e = k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2;
      hv.tilt = hv.tipping.from + (hv.tipping.to - hv.tipping.from) * e;
      // contents pour out once the cell passes horizontal
      if (k > 0.45) this.spillCell(a, hv.upCell, hv.tilt);
      if (k >= 1) {
        const oldUp = hv.upCell;
        this.spillCell(a, oldUp, hv.tilt);
        hv.upCell = hv.tipping.newUp;
        hv.tipping = null;
        hv.tips.push(t);
        const mt = this.mt(t);
        this.event(t, "tip", { alliance: a, points: mt <= END_S ? POINTS.tip : 0 });
      }
    }
  }

  /**
   * A tipping cell throws its contents out. The cell swings down fast (its opening moves at about
   * 1 m/s at mid-swing) and the balls leave it rolling, so on the real field they bounce and roll
   * over a wide area, not into a pile under the opening (team, 2026-12-15). Each ball leaves from
   * across the opening's width, flung outward 1-2.2 m/s and sideways up to +-0.9 m/s.
   */
  private spillCell(a: Alliance, side: CellSide, tilt: number): void {
    const f = cellFrame(a, side, tilt);
    const halfW = m(HIVE.openingWidthIn) / 2;
    for (const e of this.elements.values()) {
      if (e.state !== "cell" || e.cell?.alliance !== a || e.cell.side !== side) continue;
      const r = () => this.rngField.next();
      const across = (r() - 0.5) * 2 * halfW * 0.8;
      const p = f.floorCenterAtOpening;
      const x = p.x + f.right.x * across;
      const y = p.y + f.right.y * across;
      // horizontal outward direction of the cell
      const hl = Math.hypot(f.along.x, f.along.y) || 1;
      const ox = f.along.x / hl;
      const oy = f.along.y / hl;
      const out = 1.0 + r() * 1.2;
      const side_ = (r() - 0.5) * 1.8 + (across / halfW) * 0.4;
      this.releaseToField(e, x, y, p.z - 0.05, ox * out + f.right.x * side_, oy * out + f.right.y * side_, -0.3 - r() * 0.6);
    }
  }

  // =============================================================================== rules

  /** G407 instances in AUTO: each stretch of 5 or more elements CONTROLLED is one. */
  private trackG407(t: number, held: number): void {
    const g = this.g407;
    if (held <= ROBOT_RULES.controlLimit) {
      g.over = false;
      return;
    }
    if (!g.over) {
      g.over = true;
      g.start = t;
      g.longCounted = false;
      g.instances++;
    }
    if (held > g.maxHeld) g.maxHeld = held;
    if (!g.longCounted && t - g.start > FOULS.momentaryS) {
      g.longCounted = true;
      g.longInstances++;
    }
  }

  /** G407 STRATEGIC, as the manual's examples read: 6+ held, 2+ long instances, or repeated instances. */
  private g407Strategic(): string | null {
    const g = this.g407;
    if (g.maxHeld >= FOULS.g407StrategicHeld) return `controlled ${g.maxHeld} at once`;
    if (g.longInstances >= FOULS.g407StrategicLongInstances) return `${g.longInstances} instances of 5+ for more than ${FOULS.momentaryS} s`;
    if (g.instances >= FOULS.g407RepeatedInstances) return `${g.instances} instances of 5+`;
    return null;
  }

  private touchingWall(): boolean {
    const p = this.robotBody.translation();
    const h = yawOf(this.robotBody.rotation());
    const fp = robotFootprint(this.robot, p.x / 0.0254, p.y / 0.0254, h);
    const tol = 0.35; // in
    return fp.some((q) => Math.abs(q.x) >= FIELD.halfIn - tol || Math.abs(q.y) >= FIELD.halfIn - tol);
  }

  private assessAuto(): { leave: boolean; park: boolean; held: number } {
    const p = this.robotBody.translation();
    const h = yawOf(this.robotBody.rotation());
    const fp = robotFootprint(this.robot, p.x / 0.0254, p.y / 0.0254, h);
    return { leave: !this.touchingWall(), park: polyOverlapsRect(fp, ZONES.loading[this.alliance]), held: this.heldCount() };
  }

  private stepRules(t: number, matchT: number): void {
    if (!Number.isFinite(this.tStart) || matchT < 0) return;
    // control limit
    const held = this.heldCount();
    if (held > this.maxHeld) this.maxHeld = held;
    if (held > ROBOT_RULES.controlLimit && !this.violations.includes("G407: controlled more than 4 scoring elements"))
      this.violations.push("G407: controlled more than 4 scoring elements");
    if (matchT <= AUTO_S) this.trackG407(t, held);
    if (matchT > AUTO_S) return;
    // AUTO side rule (G402 risk): leaving our side
    if (!this.crossedCenter) {
      const p = this.robotBody.translation();
      const h = yawOf(this.robotBody.rotation());
      const fp = robotFootprint(this.robot, p.x / 0.0254, p.y / 0.0254, h);
      const crossed = this.alliance === "red" ? fp.some((q) => q.x > 0) : fp.some((q) => q.x < 0);
      if (crossed) {
        this.crossedCenter = true;
        this.event(t, "crossed_center", {});
      }
    }
    // contacts, checked at 50 Hz
    if (Math.round(t / this.opts.dt) % Math.max(1, Math.round(0.02 / this.opts.dt)) === 0) {
      const hive = this.physics.touching(this.robotBody, this.physics.hiveLegHandles);
      if (hive && !this.wasTouchingHive) {
        this.hiveContacts++;
        this.event(t, "hive_contact", {});
      }
      this.wasTouchingHive = hive;
    }
  }

  // =============================================================================== recording

  private event(t: number, type: string, extra: Record<string, unknown> = {}): void {
    this.events.push({ t: Number.isFinite(t) ? this.mt(t) : -Infinity, type, ...extra });
  }

  private hide(el: Element, t: number): void {
    if (el.hiddenSince === null) el.hiddenSince = this.mt(t);
  }

  private unhide(el: Element, t: number): void {
    if (el.hiddenSince !== null) {
      (el.track.hidden ??= []).push([el.hiddenSince, this.mt(t)]);
      el.hiddenSince = null;
      el.lastRec = null;
    }
  }

  private sample(t: number): void {
    const mt = round3(this.mt(t));
    const b = this.robotBody;
    const p = b.translation();
    const q = b.rotation();
    pushPose(this.robotTrack, mt, p, q, null);
    for (const el of this.elements.values()) {
      if (!el.body) continue;
      if (el.body.isSleeping() && el.lastRec) continue;
      const bp = el.body.translation();
      const rec = [Math.round(bp.x * 1000), Math.round(bp.y * 1000), Math.round(bp.z * 1000)];
      if (el.lastRec && Math.abs(rec[0]! - el.lastRec[0]!) + Math.abs(rec[1]! - el.lastRec[1]!) + Math.abs(rec[2]! - el.lastRec[2]!) < 3) continue;
      el.lastRec = rec;
      pushPose(el.track, mt, bp, el.body.rotation(), rec);
    }
    // balls resting in a CELL have no body: record where they sit (packed, at the HIVE's tilt) so
    // the viewer shows them inside the CELL, from the match start (the 3 NECTAR) or when they land
    if ([...this.elements.values()].some((e) => e.state === "cell" && !e.body)) {
      const { balls, ids } = this.restingBalls();
      ids.forEach((id, i) => {
        const el = this.elements.get(id);
        if (!el || el.body) return;
        if (el.hiddenSince !== null) this.unhide(el, t);
        const bp = balls[i]!.pos;
        const rec = [Math.round(bp.x * 1000), Math.round(bp.y * 1000), Math.round(bp.z * 1000)];
        if (el.lastRec && Math.abs(rec[0]! - el.lastRec[0]!) + Math.abs(rec[1]! - el.lastRec[1]!) + Math.abs(rec[2]! - el.lastRec[2]!) < 3) return;
        el.lastRec = rec;
        pushPose(el.track, mt, bp, { w: 1, x: 0, y: 0, z: 0 }, rec);
      });
    }
    for (const a of ["red", "blue"] as Alliance[]) {
      const ht = this.hiveTilt[a];
      const v = round3(this.hives[a].tilt);
      if (ht.v.length === 0 || ht.v[ht.v.length - 1] !== v) {
        ht.t.push(mt);
        ht.v.push(v);
      }
    }
    // channels
    const ch = (name: string, unit: string, v: number) => {
      const c = (this.channels[name] ??= { unit, t: [], v: [] });
      c.t.push(mt);
      c.v.push(round3(v));
    };
    ch("battery", "V", this.battery.voltage);
    for (const w of this.wheels) ch(`power.${w.motor.port.name}`, "duty", w.motor.port.appliedDuty);
    for (const l of this.launchers) {
      ch(`flywheel.${l.cfg.name}`, "ticks/s", l.omega * l.motor.ticksPerRad * l.cfg.launchSign);
      const port = l.motor.port;
      ch(`flywheelTarget.${l.cfg.name}`, "ticks/s", port.velocityCommand ? port.velocityTarget * l.cfg.launchSign : port.power * ((port.maxRpm * port.ticksPerRev) / 60) * 0.85 * l.cfg.launchSign);
      ch(`gate.${l.cfg.name}`, "pos", l.gate.actual);
    }
    if (this.pinpoint) {
      this.ghost ??= { t: [], x: [], y: [], h: [], source: "pinpoint" };
      // pinpoint pose is relative to where it was reset; map it into the field using the start pose
      const sp = this.startPose();
      const e = this.pinpoint.est;
      const c = Math.cos(sp.h);
      const s = Math.sin(sp.h);
      this.ghost.t.push(mt);
      this.ghost.x.push(round3(sp.x + c * e.x - s * e.y));
      this.ghost.y.push(round3(sp.y + s * e.x + c * e.y));
      this.ghost.h.push(round3(sp.h + e.h));
    }
    const sc = this.liveScore();
    const last = this.scoreSamples[this.scoreSamples.length - 1];
    if (!last || last.red !== sc.red || last.blue !== sc.blue) this.scoreSamples.push({ t: mt, ...sc });
  }

  private liveScore(): { red: number; blue: number } {
    const s = { red: 0, blue: 0 };
    for (const a of ["red", "blue"] as Alliance[]) for (const tt of this.hives[a].tips) if (this.mt(tt) <= END_S) s[a] += POINTS.tip;
    if (this.autoSnapshot) s[this.alliance] += (this.autoSnapshot.leave ? POINTS.leave : 0) + (this.autoSnapshot.park ? POINTS.autoPark : 0);
    return s;
  }

  // =============================================================================== results

  result(): MatchResult {
    const snap = this.autoSnapshot ?? { leave: false, park: false, held: this.heldCount() };
    const hv = this.hives[this.alliance];
    const tips = hv.tips.filter((t) => this.mt(t) <= END_S);
    const p = this.robotBody.translation();
    const h = yawOf(this.robotBody.rotation());
    const autoPoints = (snap.leave ? POINTS.leave : 0) + (snap.park ? POINTS.autoPark : 0) + tips.length * POINTS.tip;
    const strategic = this.g407Strategic();
    const foulPoints = strategic ? FOULS.major : 0;
    const violations = [...this.violations];
    if (strategic) violations.push(`G407 STRATEGIC (${strategic}): MAJOR FOUL, ${FOULS.major} points to the opponent, and a YELLOW CARD`);
    let cellElements = 0;
    for (const e of this.elements.values()) if (e.state === "cell" && e.cell?.alliance === this.alliance && e.cell.side === hv.upCell) cellElements++;
    const runFor = Math.max(1e-9, Math.min(this.tCodeEnded || this.tCode, this.tStart + this.autoS) - this.tStart);
    return {
      ok: this.crash === null && this.startViolations.length === 0,
      crashed: this.crash,
      autoPoints,
      foulPoints,
      score: autoPoints - foulPoints,
      g407: { instances: this.g407.instances, longInstances: this.g407.longInstances, maxHeld: this.g407.maxHeld, strategic: strategic !== null },
      leave: snap.leave,
      park: snap.park,
      tips: tips.length,
      tipTimes: tips.map((t) => round3(this.mt(t))),
      cellElements,
      shotsFired: this.shotsFired,
      shotsInCell: this.shotsInCell,
      shotsBouncedOut: this.shots.filter((x) => x.result === "bounced-out").length,
      shotsRimOut: this.shots.filter((x) => x.result === "rim-out").length,
      dropped: this.dropped,
      collisions: this.collisions,
      hiveContacts: this.hiveContacts,
      crossedCenter: this.crossedCenter,
      violations,
      startViolations: [...this.startViolations],
      maxHeld: this.maxHeld,
      heldAtAutoEnd: snap.held,
      partnerScored: this.events.filter((e) => e.type === "partner_score").length,
      final: { xIn: round3(p.x / 0.0254), yIn: round3(p.y / 0.0254), headingDeg: round3((h * 180) / Math.PI) },
      loopHz: runFor > 0.1 ? round3(this.loopCount / runFor) : 0,
      timeline: this.events.filter((e) => ["shot", "cell", "tip", "auto_end", "crash", "opmode_end", "crossed_center", "hive_contact", "intake", "drop", "partner_score", "partner_miss", "tip_start", "bounce_out", "rim_out", "knocked_out"].includes(e.type)).map((e) => ({ t: round3(e.t), type: e.type })),
      ...(this.cameraStats.frames
        ? { camera: { mode: this.opts.camera, ...this.cameraStats, renderMs: Math.round(this.cameraStats.renderMs) } }
        : {}),
    };
  }

  replay(meta: { opmode: string; javaClass: string; variant?: string }): Replay {
    for (const el of this.elements.values()) if (el.hiddenSince !== null) this.unhide(el, this.tPhys);
    const objects: SceneObject[] = [
      { id: "robot", type: "robot", model: this.robot.name, dims: { l: m(this.robot.lengthIn), w: m(this.robot.widthIn), h: m(this.robot.heightIn) }, outline: this.robot.shape?.footprintIn.flatMap(([x, y]) => [m(x), m(y)]), color: this.robot.visual?.color, alliance: this.alliance },
      { id: "hive-red", type: "hive", model: "hive-red", dims: {}, alliance: "red" },
      { id: "hive-blue", type: "hive", model: "hive-blue", dims: {}, alliance: "blue" },
    ];
    const tracks: Record<string, Track> = { robot: this.robotTrack };
    for (const el of this.elements.values()) {
      if (el.track.t.length === 0) continue;
      const id = `e${el.id}`;
      objects.push({ id, type: el.kind, model: el.kind, dims: { r: m(ELEMENT[el.kind].diaIn) / 2 }, color: ELEMENT[el.kind].color });
      tracks[id] = el.track;
    }
    return {
      version: REPLAY_VERSION,
      meta: { ...meta, scenario: this.scenario, seed: this.scenario.seed, robot: this.robot.name, createdAt: new Date().toISOString(), durationS: this.open ? Math.round((this.tPhys - this.tStart) * 100) / 100 : END_S, simVersion: SIM_VERSION, environment: this.open ? "open" : "match", cameras: this.robot.cameras?.map((c) => ({ name: c.name, xIn: c.xIn, yIn: c.yIn, zIn: c.zIn, yawDeg: c.yawDeg, pitchDeg: c.pitchDeg, rollDeg: c.rollDeg, width: c.width, height: c.height, fx: c.fx, fy: c.fy, cx: c.cx, cy: c.cy })) },
      scene: { field: "biobuzz-2026", objects },
      tracks,
      hiveTilt: this.hiveTilt,
      ghost: this.ghost ?? undefined,
      planned: this.planned.length ? this.planned : undefined,
      events: this.events.map((e) => ({ ...e, t: Number.isFinite(e.t) ? round3(e.t) : -99 })),
      telemetry: this.telemetryFrames.map((f) => ({ t: round3(f.t), lines: f.lines })),
      log: this.logs,
      channels: this.channels,
      shots: this.shots,
      score: this.scoreSamples,
      camera: this.camFrames,
      result: this.result(),
    };
  }

  /** Planned paths published by robot-side libraries (Pedro port). */
  planned: { t: number; points: [number, number][] }[] = [];
  publishPlannedPath(points: [number, number][]): void {
    this.planned.push({ t: round3(this.mt(this.tCode)), points });
  }

  /** Ghost pose published by robot-side localization (e.g. Pedro follower); replaces the pinpoint ghost. */
  publishGhost(x: number, y: number, h: number, source: string): void {
    if (!this.ghost || this.ghost.source !== source) this.ghost = { t: [], x: [], y: [], h: [], source };
    const mt = round3(this.mt(this.tCode));
    if (this.ghost.t.length && mt - this.ghost.t[this.ghost.t.length - 1]! < this.opts.samplePeriod) return;
    this.ghost.t.push(mt);
    this.ghost.x.push(round3(x));
    this.ghost.y.push(round3(y));
    this.ghost.h.push(round3(h));
  }

  /** True robot pose (m, rad) for tests and tools. */
  /** Battery voltage as the hubs measure it (V). */
  batteryVoltage(): number {
    return this.battery.voltage;
  }

  truePose(): { x: number; y: number; h: number } {
    const p = this.robotBody.translation();
    return { x: p.x, y: p.y, h: yawOf(this.robotBody.rotation()) };
  }

  motor(name: string): MotorUnit | undefined {
    return this.motorUnits.get(name);
  }

  /** Current match time (s). */
  matchTime(): number {
    return this.mt(this.tCode);
  }

  free(): void {
    this.physics.free();
  }

  /** Exposed for tests: the encoder position of a motor port. */
  encoder(name: string): number {
    return encoderPosition(this.ports.get(name) as MotorPort);
  }
}

function pushPose(tr: Track, t: number, p: V3, q: { w: number; x: number; y: number; z: number }, mm: number[] | null): void {
  tr.t.push(t);
  const r = mm ?? [Math.round(p.x * 1000), Math.round(p.y * 1000), Math.round(p.z * 1000)];
  tr.p.push(r[0]!, r[1]!, r[2]!, Math.round(q.w * 1e4), Math.round(q.x * 1e4), Math.round(q.y * 1e4), Math.round(q.z * 1e4));
}

function round3(x: number): number {
  return Math.round(x * 1000) / 1000;
}

function clampAbs(x: number, lim: number): number {
  return Math.max(-lim, Math.min(lim, x));
}

function distPointPoly(px: number, py: number, poly: { x: number; y: number }[]): number {
  let best = Infinity;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i]!;
    const b = poly[(i + 1) % poly.length]!;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const t = Math.max(0, Math.min(1, ((px - a.x) * dx + (py - a.y) * dy) / (dx * dx + dy * dy)));
    best = Math.min(best, Math.hypot(a.x + t * dx - px, a.y + t * dy - py));
  }
  return best;
}

void quatZ;
void quatYaw;
void hivePivot;

/** 2x2 box downsampling of an 8-bit image (recorded camera frames). */
function halve(img: Uint8Array, w: number, h: number): Uint8Array {
  const W = w >> 1;
  const H = h >> 1;
  const out = new Uint8Array(W * H);
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const k = 2 * y * w + 2 * x;
      out[y * W + x] = (img[k]! + img[k + 1]! + img[k + w]! + img[k + w + 1]! + 2) >> 2;
    }
  return out;
}

/**
 * Line-of-sight test for a camera: field structures and elements (Rapier colliders, not the camera's
 * own robot) and the HIVE cells (boxes; a tag's own cell does not hide it).
 */
export function lineBlocker(physics: PhysicsWorld, robot: RAPIER.RigidBody, boxes: ReturnType<typeof cellBox>[]): LineBlocked {
  return (from, to, tag) => {
    const d = sub(to, from);
    const len = Math.hypot(d.x, d.y, d.z);
    if (len < 1e-6) return false;
    const dir = { x: d.x / len, y: d.y / len, z: d.z / len };
    const reach = len - 0.01; // stop short of the tag's own surface
    const hit = physics.world.castRay(new RAPIER.Ray(from, dir), reach, true, undefined, undefined, undefined, robot);
    if (hit) return true;
    // a point just behind the tag face lies in the tag's own cell
    const behind = { x: tag.center.x - tag.normal.x * 0.02, y: tag.center.y - tag.normal.y * 0.02, z: tag.center.z - tag.normal.z * 0.02 };
    for (const b of boxes) {
      if (pointInBox(behind, b)) continue;
      if (segmentHitsBox(from, dir, reach, b)) return true;
    }
    return false;
  };
}
