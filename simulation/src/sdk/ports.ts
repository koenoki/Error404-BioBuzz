/**
 * Device ports: the plain state shared between the simulated SDK (which robot code calls) and the
 * simulator (which reads commands and writes sensor values every physics step).
 *
 * All values here are in the hardware's own frame: motor power/velocity/position are as the hub
 * sees them, before the SDK applies DcMotor.Direction.
 */

export type RunMode = "RUN_WITHOUT_ENCODER" | "RUN_USING_ENCODER" | "RUN_TO_POSITION" | "STOP_AND_RESET_ENCODER";
export type ZeroPower = "BRAKE" | "FLOAT" | "UNKNOWN";

export interface Pidf {
  p: number;
  i: number;
  d: number;
  f: number;
}

/** A REV hub: bus cost per transaction and bulk-caching state. */
export interface Hub {
  name: string;
  /** Seconds per command/read transaction. */
  transaction: number;
  bulkMode: "OFF" | "AUTO" | "MANUAL";
  /** Items read since the last bulk refresh (AUTO mode refreshes when an item is read twice). */
  bulkRead: Set<string>;
  bulkValid: boolean;
  /** Values captured by the last bulk read (encoder positions/velocities, digital inputs). */
  bulkSnapshot: Map<string, number>;
  /** Battery voltage as measured by this hub (V). */
  voltage: number;
}

export interface MotorPort {
  kind: "motor";
  name: string;
  hub: Hub;
  port: number;
  /** Motor type info, as MotorConfigurationType would report. */
  ticksPerRev: number;
  maxRpm: number;
  /** Commanded power in [-1, 1] (hardware frame). */
  power: number;
  /** True when the last command was setVelocity (ticks/s target in velocityTarget). */
  velocityCommand: boolean;
  /**
   * The power last sent to the hub (NaN = unknown). LynxDcMotorController keeps the last known
   * power and skips a write that would not change it, so repeated setPower(x) calls are free.
   */
  lastPowerSent: number;
  velocityTarget: number;
  mode: RunMode;
  /** Incremented on every mode change; the firmware resets its PID state on change. */
  modeGeneration: number;
  zeroPower: ZeroPower;
  targetPosition: number;
  targetPositionSet: boolean;
  targetTolerance: number;
  enabled: boolean;
  velocityPidf: Pidf;
  positionPidf: Pidf;
  /** Encoder: raw ticks (hardware frame) and offset from the last reset. */
  rawTicks: number;
  encoderOffset: number;
  /** Measured velocity, ticks/s (hardware frame, as the hub's 50 ms window reports it). */
  velocityTps: number;
  /** Motor current, A. */
  current: number;
  currentAlert: number;
  /** Duty cycle the firmware is applying (for telemetry/plots). */
  appliedDuty: number;
}

export interface ServoPort {
  kind: "servo";
  name: string;
  hub: Hub;
  port: number;
  /** Commanded position [0,1] in hardware frame, or null before the first command (PWM off). */
  commanded: number | null;
  /** Physical position [0,1] following the command at the servo's speed. */
  actual: number;
  pwmEnabled: boolean;
  /** Seconds for a full 0->1 sweep. */
  fullTravelTime: number;
}

/** Continuous-rotation servo. */
export interface CrServoPort {
  kind: "crservo";
  name: string;
  hub: Hub;
  port: number;
  power: number;
}

export interface DigitalPort {
  kind: "digital";
  name: string;
  hub: Hub;
  mode: "INPUT" | "OUTPUT";
  state: boolean;
}

/** A distance sensor; the simulator writes `distanceMm` (updated every measurement period). */
export interface DistancePort {
  kind: "distance";
  name: string;
  hub: Hub;
  distanceMm: number;
}

export interface VoltagePort {
  kind: "voltage";
  name: string;
  hub: Hub;
}

export interface ImuPort {
  kind: "imu";
  name: string;
  hub: Hub;
  /** True robot yaw (rad, CCW+) maintained by the simulator, plus pitch/roll. */
  yaw: number;
  pitch: number;
  roll: number;
  yawRate: number;
  /** Offset applied by resetYaw (rad). */
  yawZero: number;
  /** Accumulated gyro drift (rad). */
  drift: number;
  initialized: boolean;
}

/** goBILDA Pinpoint odometry computer. */
export interface PinpointPort {
  kind: "pinpoint";
  name: string;
  hub: Hub;
  /** Device-reported pose in its frame (mm, mm, rad) and velocities. */
  x: number;
  y: number;
  h: number;
  vx: number;
  vy: number;
  vh: number;
  encX: number;
  encY: number;
  /** Configured by robot code */
  offsetX: number;
  offsetY: number;
  ticksPerMm: number;
  dirX: 1 | -1;
  dirY: 1 | -1;
  yawScalar: number;
  /** Set by robot code (setPosition / reset), applied by the simulator on its next step. */
  pendingSet: { x: number; y: number; h: number } | null;
  pendingReset: boolean;
  status: string;
}

export interface CameraDetection {
  id: number;
  /** ftcPose (inches, degrees) */
  x: number;
  y: number;
  z: number;
  yaw: number;
  pitch: number;
  roll: number;
  range: number;
  bearing: number;
  elevation: number;
  /** pixel centre and corners */
  cx: number;
  cy: number;
  corners: [number, number][];
  decisionMargin: number;
  hamming: number;
  /** capture time, seconds since INIT */
  captureTime: number;
}

export interface CameraPort {
  kind: "camera";
  name: string;
  /** Resolution chosen by robot code (pixels). */
  width: number;
  height: number;
  streaming: boolean;
  /** Latest frame's detections, published by the simulator after processing latency. */
  detections: CameraDetection[];
  /** Incremented when a new frame's results are published. */
  frameSeq: number;
  /** Seq last consumed by getFreshDetections(). */
  consumedSeq: number;
  /** Processors attached (only AprilTag is simulated). */
  aprilTagEnabled: boolean;
  /** Seconds per frame. */
  framePeriod: number;
  /** AprilTag decimation set by robot code (faithful camera; default 2). */
  decimation?: number;
}

export type DevicePort = MotorPort | ServoPort | CrServoPort | DigitalPort | DistancePort | VoltagePort | ImuPort | PinpointPort | CameraPort;

export function newHub(name: string, transaction: number): Hub {
  return { name, transaction, bulkMode: "OFF", bulkRead: new Set(), bulkValid: false, bulkSnapshot: new Map(), voltage: 12.5 };
}

export function newMotorPort(name: string, hub: Hub, port: number, ticksPerRev: number, maxRpm: number): MotorPort {
  const maxTps = (maxRpm * ticksPerRev) / 60;
  return {
    kind: "motor",
    name,
    hub,
    port,
    ticksPerRev,
    maxRpm,
    power: 0,
    velocityCommand: false,
    lastPowerSent: Number.NaN,
    velocityTarget: 0,
    mode: "RUN_WITHOUT_ENCODER",
    modeGeneration: 0,
    zeroPower: "BRAKE",
    targetPosition: 0,
    targetPositionSet: false,
    targetTolerance: 5,
    enabled: true,
    // REV hub defaults (LynxDcMotorController): velocity P=10 I=3 D=0 F=32767/maxTps... the hub uses F=0
    // by default for velocity and the SDK sets defaults from the motor type; keep the ftc-sim choice.
    velocityPidf: { p: 10, i: 3, d: 0, f: 32767 / maxTps },
    positionPidf: { p: 10, i: 0, d: 0, f: 0 },
    rawTicks: 0,
    encoderOffset: 0,
    velocityTps: 0,
    current: 0,
    currentAlert: 0,
    appliedDuty: 0,
  };
}

export function newServoPort(name: string, hub: Hub, port: number, fullTravelTime: number, initial = 0.5): ServoPort {
  return { kind: "servo", name, hub, port, commanded: null, actual: initial, pwmEnabled: false, fullTravelTime };
}

export function encoderPosition(p: MotorPort): number {
  return Math.round(p.rawTicks - p.encoderOffset);
}
