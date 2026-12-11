/**
 * Robot configuration files (configs/robots/*.yaml): geometry, drivetrain, hardware map,
 * mechanisms, sensors. Units in the file are inches/degrees/seconds as teams measure them; they
 * are converted to SI when the robot is built. See configs/robots/starter-bot.yaml.
 */
import { readFileSync } from "node:fs";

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
  /** Minimum tag size in pixels to decode. */
  minTagPx: number;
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
    wheels: { leftFront: WheelConfig; rightFront: WheelConfig; leftBack: WheelConfig; rightBack: WheelConfig };
  };
  motors?: (DeviceRef & { model: string })[];
  servos?: (DeviceRef & { fullTravelS: number })[];
  crservos?: DeviceRef[];
  digital?: DeviceRef[];
  imu?: DeviceRef & { noiseDeg?: number; driftDegPerMin?: number };
  pinpoint?: PinpointConfig;
  cameras?: CameraConfig[];
  launchers?: LauncherConfig[];
  intake?: IntakeConfig;
  /** Elements the robot can hold in total. */
  capacity: number;
  /** Visual model for viewers (2D/3D); optional. */
  visual?: { color?: string; parts?: { name: string; xIn: number; yIn: number; zIn: number; lIn: number; wIn: number; hIn: number; color?: string }[] };
}

export function loadRobotConfig(path: string): RobotConfig {
  const raw = Bun.YAML.parse(readFileSync(path, "utf8")) as RobotConfig;
  validateRobot(raw, path);
  return raw;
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
  if (r.imu) dev(r.imu, "imu");
  if (r.pinpoint) dev(r.pinpoint, "pinpoint");
  for (const l of r.launchers ?? []) {
    need(names.has(l.motor.name), `launcher ${l.name}: motor "${l.motor.name}" must be listed under motors`);
    need(names.has(l.gate.servo.name), `launcher ${l.name}: gate servo "${l.gate.servo.name}" must be listed under servos`);
  }
  for (const m of r.intake?.motors ?? []) need(names.has(m.name), `intake motor "${m.name}" must be listed under motors`);
  need(r.capacity >= 0, "capacity is required");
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
