/**
 * Robot configuration files (configs/robots/*.yaml): geometry, drivetrain, hardware map,
 * mechanisms, sensors. Units in the file are inches/degrees/seconds as teams measure them; they
 * are converted to SI when the robot is built. See configs/robots/starter-bot.yaml.
 */
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

export type HubName = string;

export interface DeviceRef {
  name: string;
  hub: HubName;
  port: number;
}

export interface WheelConfig extends DeviceRef {
  /** Robot-frame position of the wheel contact (in): +x forward, +y left. Defaults from wheelbase/track. */
  xIn?: number;
  yIn?: number;
  /** +1 if positive hardware power drives this wheel forward, -1 if it drives it backward (mirrored mount). */
  forwardSign: 1 | -1;
}

/**
 * Calibration multipliers on a motor's datasheet model (fitted by system identification):
 * torque (stall torque), free speed, and gearbox friction. Missing = 1.
 */
export interface MotorCalib {
  torqueScale?: number;
  speedScale?: number;
  frictionScale?: number;
}

export interface LauncherConfig {
  name: string;
  /** Which elements this launcher fires. */
  element: "pollen" | "nectar";
  motor: DeviceRef & { model: string };
  /** +1 if positive hardware velocity spins the flywheel in the launching direction. */
  launchSign: 1 | -1;
  flywheelInertia: number;
  flywheelRadiusIn: number;
  /** Ball exit speed = efficiency x flywheel surface speed. */
  exitEfficiency: number;
  /** Fraction of flywheel speed lost per shot. */
  speedDropPerShot: number;
  /** Minimum flywheel surface speed (m/s) for a ball to leave; slower balls drop at the robot. */
  minSurfaceSpeed: number;
  hoodAngleDeg: number;
  /** Exit point and direction in the robot frame. */
  exit: { xIn: number; yIn: number; zIn: number; yawDeg: number };
  gate: { servo: DeviceRef; fullTravelS: number; /** hardware-frame servo position range in which the gate is open */ openRange: [number, number] };
  /** Seconds between balls entering the flywheel while the gate is open. */
  feedIntervalS: number;
  spread: { speedPct: number; angleDeg: number };
  /**
   * Spin the ball leaves with (it lifts the ball in flight and decides whether it stays in the
   * CELL): backspinRatio = the spin's surface speed / the exit speed (+ backspin, - topspin; about
   * +1 for a ball rolling off a hood above the wheel, -1 for one rolling on a ramp under the wheel),
   * sidespinRatio the same about the vertical, spreadPct the shot-to-shot spread (1 sigma, % of the
   * spin). The launcher simulator reports these for a design (its profile). Default: no spin.
   */
  spin?: { backspinRatio: number; sidespinRatio?: number; spreadPct?: number };
}

export interface FlowerPickupServo {
  name: string;
  deployedRange: [number, number];
  stowed: number;
}

export interface IntakeConfig {
  motors: (DeviceRef & { model: string; inSign: 1 | -1 })[];
  /** Capture zone in the robot frame (in). */
  zone: { xMinIn: number; xMaxIn: number; yMinIn: number; yMaxIn: number };
  minPower: number;
  /** Seconds for an element in the zone to be pulled in (mean). */
  captureTimeS: number;
  /** Probability a capture attempt succeeds. */
  successProb: number;
  /** Which launcher each element kind goes to. */
  routes: { pollen?: string; nectar?: string };
  /**
   * Most elements each route (launcher queue) holds; an element arriving at a full route is not
   * taken in. Missing = only the robot's total `capacity` limits intake.
   */
  routeCapacity?: { pollen?: number; nectar?: number };
  /**
   * Taking the bottom POLLEN out of a FLOWER (through its 3.55 in Retrieval Opening, G418).
   * Absent: this intake cannot reach it. `servos`: each must be powered and within its
   * `deployedRange` (hardware frame, after the SDK's direction) for the intake to take it, e.g. a
   * ramp brought down to the floor; `stowed` is where simulator-driven robots put them back.
   */
  flowerPickup?: { servos?: FlowerPickupServo[] };
  /**
   * Seconds from capture until an element reaches its launcher's queue (a sorter's slope): until
   * then the robot CONTROLS it (G407) but it can't be fired or seen by a queue sensor. Default 0.
   */
  sortDelayS?: number;
}

/**
 * A distance sensor (REV 2m Distance Sensor class) looking down a launcher's queue: it reads
 * `emptyIn` with the queue empty, and `pitchIn` less for each element waiting in it. Code counts
 * the elements from it as round((emptyIn - reading) / pitchIn).
 */
export interface QueueSensorConfig extends DeviceRef {
  /** Launcher whose queue it sees. */
  watches: string;
  emptyIn: number;
  pitchIn: number;
  /** Gaussian noise of a reading, 1 sigma (in). Default 0.15. */
  noiseIn?: number;
  /** Seconds between new measurements (the sensor's timing budget). Default 0.033. */
  periodS?: number;
}

export interface CameraConfig {
  name: string;
  /** Mount pose in the robot frame: position (in), yaw (deg, + = left), pitch (deg, + = up), roll. */
  xIn: number;
  yIn: number;
  zIn: number;
  yawDeg: number;
  pitchDeg: number;
  rollDeg: number;
  /** Native resolution of the intrinsics below. */
  width: number;
  height: number;
  fx: number;
  fy: number;
  cx: number;
  cy: number;
  fps: number;
  latencyMs: number;
  maxRangeIn: number;
  /** Tags viewed more obliquely than this are not decoded. */
  maxViewAngleDeg: number;
  /**
   * Fast camera: shortest projected tag side (px) at which half the tags decode with decimation 1;
   * the threshold scales with the decimation the code sets (FTC default 2). About 10.5 for 36h11
   * (measured with `bun sim camera-check`).
   */
  minTagPx: number;
  /** Exposure time (ms): image smear while turning or driving makes tags fail to decode. Default 10. */
  exposureMs?: number;
  /** Lens distortion (OpenCV Brown-Conrady, from teamwebcamcalibrations.xml); used by the faithful camera. */
  distortion?: { k1: number; k2: number; p1: number; p2: number; k3: number };
}

/**
 * A mechanism that puts held elements into the top of a FLOWER (Competition Manual 9.7, G418.A:
 * only through the top): an arm on a servo. While the servo is inside `deployedRange` and the
 * arm's tip (`reachIn`, robot frame) is over a FLOWER's top opening, one element from `from` (a
 * route/launcher queue name) goes in every `intervalS`. Over no FLOWER it drops the element there.
 */
export interface FlowerPlacerConfig {
  servo: string;
  /** Hardware-frame servo position range in which the arm is out over the FLOWER. */
  deployedRange: [number, number];
  /** Arm tip in the robot frame (in). */
  reachIn: { xIn: number; yIn: number };
  /** How far (in) the tip may be from a FLOWER's axis and still place into it. Default 2.5. */
  toleranceIn?: number;
  /** Queues it takes from, first non-empty first (e.g. ["nectar", "pollen"]). */
  from: string[];
  intervalS: number;
}

export interface PinpointConfig extends DeviceRef {
  /** Pod positions (in) as goBILDA defines offsets: X pod is sideways offset, Y pod forward offset. */
  xPodOffsetIn: number;
  yPodOffsetIn: number;
  /** Fractional scale error of each pod (calibration error; randomizable). */
  scaleErrorX?: number;
  scaleErrorY?: number;
}

export interface RobotConfig {
  name: string;
  description?: string;
  /**
   * Another robot config (path relative to this file) that this one starts from; fields given
   * here replace the parent's (objects merge key by key; lists of named items merge by name).
   * Fitted calibrations use this to override only what system identification measured.
   */
  extends?: string;
  /** Provenance of fitted values (written by `sim sysid fit`). */
  calibration?: Record<string, unknown>;
  lengthIn: number;
  widthIn: number;
  heightIn: number;
  massKg: number;
  /** Yaw moment of inertia (kg m^2); default uniform box. */
  yawInertia?: number;
  hubs: Record<HubName, { transactionMs: number }>;
  battery: { openCircuitV: number; internalOhm: number };
  drivetrain: {
    type: "mecanum";
    motorModel: string;
    wheelRadiusIn: number;
    wheelbaseIn: number;
    trackWidthIn: number;
    wheelInertia: number;
    /** Traction coefficient along the roller-normal direction. */
    friction: number;
    /** Slip speed (m/s) at which traction reaches ~76% of its maximum (tanh model). */
    slipSpeed: number;
    /** Viscous drag along the free roller direction, N per m/s per wheel. */
    rollerDrag: number;
    /** Rolling resistance as a fraction of each wheel's normal force (default 0.015). */
    rollingResistance?: number;
    /** Calibration of the four drive motors. */
    calib?: MotorCalib;
    wheels: { leftFront: WheelConfig; rightFront: WheelConfig; leftBack: WheelConfig; rightBack: WheelConfig };
  };
  motors?: (DeviceRef & { model: string; calib?: MotorCalib })[];
  servos?: (DeviceRef & { fullTravelS: number })[];
  crservos?: DeviceRef[];
  digital?: DeviceRef[];
  /** Distance sensors that see how many elements wait in a launcher's queue. */
  queueSensors?: QueueSensorConfig[];
  imu?: DeviceRef & { noiseDeg?: number; driftDegPerMin?: number };
  pinpoint?: PinpointConfig;
  cameras?: CameraConfig[];
  launchers?: LauncherConfig[];
  intake?: IntakeConfig;
  /** Puts held elements into the top of a FLOWER (TELEOP: FLOWER scoring). */
  flowerPlacer?: FlowerPlacerConfig;
  /** Elements the robot can hold in total. */
  capacity: number;
  /**
   * Shape from photos (`sim robot-from-photos`), instead of the lengthIn x widthIn x heightIn box.
   * Inches, robot frame (+x forward, +y left, +z up from the floor, origin at the footprint centre).
   */
  shape?: RobotShape;
  /** Visual model for viewers (2D/3D); optional. */
  visual?: { color?: string; parts?: { name: string; xIn: number; yIn: number; zIn: number; lIn: number; wIn: number; hIn: number; color?: string }[] };
}

export interface RobotShape {
  /** Convex outline seen from above: rules checks (zones, contact) and viewers. */
  footprintIn: [number, number][];
  /** Stacked convex prisms: the physics collider. */
  prisms: { zLoIn: number; zHiIn: number; polyIn: [number, number][] }[];
  /** Visual mesh (OBJ, inches), relative to the config that names it. */
  meshObj?: string;
}

export function loadRobotConfig(path: string): RobotConfig {
  const raw = readRaw(path, []);
  validateRobot(raw, path);
  return raw;
}

function readRaw(path: string, seen: string[]): RobotConfig {
  const abs = resolve(path);
  if (seen.includes(abs)) throw new Error(`robot config: "extends" cycle: ${[...seen, abs].join(" -> ")}`);
  const raw = Bun.YAML.parse(readFileSync(abs, "utf8")) as RobotConfig;
  if (!raw.extends) return raw;
  const parent = readRaw(resolve(dirname(abs), raw.extends), [...seen, abs]);
  const merged = mergeConfig(parent, raw) as RobotConfig;
  delete merged.extends;
  return merged;
}

/**
 * Deep merge for config overlays: objects merge key by key, lists whose items all have a `name`
 * merge item by item (new names are appended), anything else is replaced.
 */
export function mergeConfig(base: unknown, over: unknown): unknown {
  if (over === undefined) return base;
  const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
  const named = (v: unknown): v is { name: string }[] => Array.isArray(v) && v.every((e) => isObj(e) && typeof e.name === "string");
  if (named(base) && named(over)) {
    const out = base.map((b) => {
      const o = over.find((e) => e.name === b.name);
      return o ? mergeConfig(b, o) : b;
    });
    for (const o of over) if (!base.some((b) => b.name === o.name)) out.push(o);
    return out;
  }
  if (isObj(base) && isObj(over)) {
    const out: Record<string, unknown> = { ...base };
    for (const [k, v] of Object.entries(over)) out[k] = mergeConfig(base[k], v);
    return out;
  }
  return over;
}

export function validateRobot(r: RobotConfig, where = "robot config"): void {
  const need = (cond: unknown, msg: string) => {
    if (!cond) throw new Error(`${where}: ${msg}`);
  };
  need(r.name, "name is required");
  need(r.massKg > 0, "massKg must be positive");
  need(r.lengthIn > 0 && r.widthIn > 0 && r.heightIn > 0, "lengthIn/widthIn/heightIn must be positive");
  need(r.drivetrain?.type === "mecanum", "only drivetrain.type: mecanum is supported");
  for (const k of ["leftFront", "rightFront", "leftBack", "rightBack"] as const) need(r.drivetrain.wheels[k]?.name, `drivetrain.wheels.${k}.name is required`);
  const names = new Set<string>();
  const hubs = Object.keys(r.hubs ?? {});
  const dev = (d: DeviceRef, what: string) => {
    need(!names.has(d.name), `duplicate device name "${d.name}"`);
    names.add(d.name);
    need(hubs.includes(d.hub), `${what} "${d.name}": unknown hub "${d.hub}" (hubs: ${hubs.join(", ")})`);
  };
  for (const w of Object.values(r.drivetrain.wheels)) dev(w, "wheel motor");
  for (const m of r.motors ?? []) dev(m, "motor");
  for (const s of r.servos ?? []) dev(s, "servo");
  for (const s of r.crservos ?? []) dev(s, "crservo");
  for (const s of r.digital ?? []) dev(s, "digital channel");
  for (const s of r.queueSensors ?? []) {
    dev(s, "queue sensor");
    need((r.launchers ?? []).some((l) => l.name === s.watches), `queue sensor "${s.name}": watches unknown launcher "${s.watches}"`);
    need(s.emptyIn > 0 && s.pitchIn > 0, `queue sensor "${s.name}": emptyIn and pitchIn must be positive`);
  }
  if (r.imu) dev(r.imu, "imu");
  if (r.pinpoint) dev(r.pinpoint, "pinpoint");
  for (const l of r.launchers ?? []) {
    if (l.spin) need(Number.isFinite(l.spin.backspinRatio) && Math.abs(l.spin.backspinRatio) <= 5 && Math.abs(l.spin.sidespinRatio ?? 0) <= 5 && (l.spin.spreadPct ?? 0) >= 0, `launcher ${l.name}: spin.backspinRatio (and sidespinRatio) between -5 and 5, spreadPct >= 0`);
    need(names.has(l.motor.name), `launcher ${l.name}: motor "${l.motor.name}" must be listed under motors`);
    need(names.has(l.gate.servo.name), `launcher ${l.name}: gate servo "${l.gate.servo.name}" must be listed under servos`);
  }
  for (const m of r.intake?.motors ?? []) need(names.has(m.name), `intake motor "${m.name}" must be listed under motors`);
  for (const s of r.intake?.flowerPickup?.servos ?? [])
    need((r.servos ?? []).some((x) => x.name === s.name), `intake.flowerPickup servo "${s.name}" must be listed under servos`);
  need(r.capacity >= 0, "capacity is required");
  if (r.shape) {
    const s = r.shape;
    const inBox = ([x, y]: [number, number]) => Math.abs(x) <= r.lengthIn / 2 + 0.01 && Math.abs(y) <= r.widthIn / 2 + 0.01;
    need(Array.isArray(s.footprintIn) && s.footprintIn.length >= 3 && s.footprintIn.every(inBox), "shape.footprintIn: at least 3 [x, y] points within lengthIn x widthIn");
    need(Array.isArray(s.prisms) && s.prisms.length > 0, "shape.prisms: at least one prism");
    for (const p of s.prisms) {
      need(p.zHiIn > p.zLoIn && p.zLoIn >= 0 && p.zHiIn <= r.heightIn + 0.01, `shape.prisms: zLoIn < zHiIn within 0..heightIn (got ${p.zLoIn}..${p.zHiIn})`);
      need(Array.isArray(p.polyIn) && p.polyIn.length >= 3 && p.polyIn.every(inBox), "shape.prisms: polyIn needs at least 3 [x, y] points within lengthIn x widthIn");
    }
  }
}

/** Wheel contact positions (m) in the robot frame. */
export function wheelPositions(r: RobotConfig): Record<"leftFront" | "rightFront" | "leftBack" | "rightBack", { x: number; y: number }> {
  const IN = 0.0254;
  const lx = (r.drivetrain.wheelbaseIn / 2) * IN;
  const ly = (r.drivetrain.trackWidthIn / 2) * IN;
  const w = r.drivetrain.wheels;
  const at = (c: WheelConfig, x: number, y: number) => ({ x: c.xIn !== undefined ? c.xIn * IN : x, y: c.yIn !== undefined ? c.yIn * IN : y });
  return {
    leftFront: at(w.leftFront, lx, ly),
    rightFront: at(w.rightFront, lx, -ly),
    leftBack: at(w.leftBack, -lx, ly),
    rightBack: at(w.rightBack, -lx, -ly),
  };
}
