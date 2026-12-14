/**
 * com.qualcomm.robotcore.hardware.* and vendor hardware, as robot code sees them.
 *
 * Behavior follows the FTC SDK (DcMotorImpl, DcMotorImplEx, ServoImpl, CRServoImpl,
 * LynxDcMotorController): direction is applied in the SDK, motor commands go to the hub as
 * hardware-frame values, setVelocity is in ticks/s, servo positions are scaled by scaleRange.
 * Every hub transaction charges the hub's bus time to the OpMode clock.
 */
import { IllegalArgumentException, RuntimeException, JEnum, ArrayList, Iterator_ } from "../translator/runtime.ts";
import { host } from "./host.ts";
import {
  encoderPosition,
  type CameraPort,
  type CrServoPort,
  type DevicePort,
  type DigitalPort,
  type DistancePort,
  type Hub,
  type ImuPort,
  type MotorPort,
  type PinpointPort,
  type ServoPort,
  type VoltagePort,
} from "./ports.ts";

// ------------------------------------------------------------------------------- bus accounting

function write(hub: Hub): void {
  host().charge(hub.transaction);
}

/**
 * A read of a bulk-cacheable item (encoder position/velocity, digital input), as the SDK's
 * LynxModule bulk caching does it. OFF: one transaction per read, live value. AUTO: one bulk
 * read serves every item until an item is read a second time. MANUAL: values stay as of the last
 * bulk read until clearBulkCache(). Cached reads return the values captured at the bulk read.
 */
function bulkRead(hub: Hub, item: string, live: () => number): number {
  if (hub.bulkMode === "OFF") {
    host().charge(hub.transaction);
    return live();
  }
  if (hub.bulkMode === "AUTO") {
    if (!hub.bulkValid || hub.bulkRead.has(item)) refreshBulk(hub);
    hub.bulkRead.add(item);
  } else if (!hub.bulkValid) refreshBulk(hub);
  return hub.bulkSnapshot.get(item) ?? live();
}

function refreshBulk(hub: Hub): void {
  host().charge(hub.transaction);
  hub.bulkRead.clear();
  hub.bulkSnapshot.clear();
  for (const [, p] of host().devices()) {
    if (p.kind === "motor" && p.hub === hub) {
      hub.bulkSnapshot.set(`pos${p.port}`, encoderPosition(p));
      hub.bulkSnapshot.set(`vel${p.port}`, p.velocityTps);
    } else if (p.kind === "digital" && p.hub === hub) hub.bulkSnapshot.set(`dig${p.name}`, p.state ? 1 : 0);
  }
  hub.bulkValid = true;
}

function read(hub: Hub): void {
  host().charge(hub.transaction);
}

// ------------------------------------------------------------------------------- enums

export class Direction extends JEnum {
  static readonly FORWARD = new Direction("FORWARD", 0);
  static readonly REVERSE = new Direction("REVERSE", 1);
  static values(): Direction[] {
    return [Direction.FORWARD, Direction.REVERSE];
  }
  static valueOf(n: string): Direction {
    return enumValueOf(Direction.values(), n);
  }
  inverted(): Direction {
    return this === Direction.FORWARD ? Direction.REVERSE : Direction.FORWARD;
  }
}

export class RunMode extends JEnum {
  static readonly RUN_WITHOUT_ENCODER = new RunMode("RUN_WITHOUT_ENCODER", 0);
  static readonly RUN_USING_ENCODER = new RunMode("RUN_USING_ENCODER", 1);
  static readonly RUN_TO_POSITION = new RunMode("RUN_TO_POSITION", 2);
  static readonly STOP_AND_RESET_ENCODER = new RunMode("STOP_AND_RESET_ENCODER", 3);
  static values(): RunMode[] {
    return [RunMode.RUN_WITHOUT_ENCODER, RunMode.RUN_USING_ENCODER, RunMode.RUN_TO_POSITION, RunMode.STOP_AND_RESET_ENCODER];
  }
  static valueOf(n: string): RunMode {
    return enumValueOf(RunMode.values(), n);
  }
  isPIDMode(): boolean {
    return this === RunMode.RUN_USING_ENCODER || this === RunMode.RUN_TO_POSITION;
  }
}

export class ZeroPowerBehavior extends JEnum {
  static readonly UNKNOWN = new ZeroPowerBehavior("UNKNOWN", 0);
  static readonly BRAKE = new ZeroPowerBehavior("BRAKE", 1);
  static readonly FLOAT = new ZeroPowerBehavior("FLOAT", 2);
  static values(): ZeroPowerBehavior[] {
    return [ZeroPowerBehavior.UNKNOWN, ZeroPowerBehavior.BRAKE, ZeroPowerBehavior.FLOAT];
  }
  static valueOf(n: string): ZeroPowerBehavior {
    return enumValueOf(ZeroPowerBehavior.values(), n);
  }
}

export class ServoDirection extends JEnum {
  static readonly FORWARD = new ServoDirection("FORWARD", 0);
  static readonly REVERSE = new ServoDirection("REVERSE", 1);
  static values(): ServoDirection[] {
    return [ServoDirection.FORWARD, ServoDirection.REVERSE];
  }
  static valueOf(n: string): ServoDirection {
    return enumValueOf(ServoDirection.values(), n);
  }
}

export class DigitalChannelMode extends JEnum {
  static readonly INPUT = new DigitalChannelMode("INPUT", 0);
  static readonly OUTPUT = new DigitalChannelMode("OUTPUT", 1);
  static values(): DigitalChannelMode[] {
    return [DigitalChannelMode.INPUT, DigitalChannelMode.OUTPUT];
  }
  static valueOf(n: string): DigitalChannelMode {
    return enumValueOf(DigitalChannelMode.values(), n);
  }
}

export class BulkCachingMode extends JEnum {
  static readonly OFF = new BulkCachingMode("OFF", 0);
  static readonly AUTO = new BulkCachingMode("AUTO", 1);
  static readonly MANUAL = new BulkCachingMode("MANUAL", 2);
  static values(): BulkCachingMode[] {
    return [BulkCachingMode.OFF, BulkCachingMode.AUTO, BulkCachingMode.MANUAL];
  }
  static valueOf(n: string): BulkCachingMode {
    return enumValueOf(BulkCachingMode.values(), n);
  }
}

export function enumValueOf<E extends JEnum>(vals: E[], n: string): E {
  const v = vals.find((e) => e.name() === n);
  if (!v) throw new IllegalArgumentException(`No enum constant ${n}`);
  return v;
}

// ------------------------------------------------------------------------------- devices

export abstract class HardwareDevice {
  constructor(protected readonly devicePort: DevicePort) {}
  getDeviceName(): string {
    return this.devicePort.name;
  }
  getConnectionInfo(): string {
    return "hub" in this.devicePort ? `${this.devicePort.hub.name}; port ${(this.devicePort as any).port ?? 0}` : "USB";
  }
  getVersion(): number {
    return 1;
  }
  resetDeviceConfigurationForOpMode(): void {}
  close(): void {}
  equals(o: unknown): boolean {
    return this === o;
  }
  hashCode(): number {
    return 0;
  }
  toString(): string {
    return this.devicePort.name;
  }
}

export abstract class DcMotorSimple extends HardwareDevice {
  static Direction = Direction;
  abstract setDirection(d: Direction): void;
  abstract getDirection(): Direction;
  abstract setPower(p: number): void;
  abstract getPower(): number;
}

export class PIDFCoefficients {
  p: number;
  i: number;
  d: number;
  f: number;
  constructor(p: number | PIDFCoefficients = 0, i = 0, d = 0, f = 0) {
    if (p instanceof PIDFCoefficients) {
      this.p = p.p;
      this.i = p.i;
      this.d = p.d;
      this.f = p.f;
    } else {
      this.p = p;
      this.i = i;
      this.d = d;
      this.f = f;
    }
  }
  toString(): string {
    return `p=${this.p.toFixed(6)} i=${this.i.toFixed(6)} d=${this.d.toFixed(6)} f=${this.f.toFixed(6)} alg=PIDF`;
  }
}

export class PIDCoefficients {
  constructor(
    public p = 0,
    public i = 0,
    public d = 0,
  ) {}
}

export class MotorConfigurationType {
  constructor(private readonly port: MotorPort) {}
  getTicksPerRev(): number {
    return this.port.ticksPerRev;
  }
  getMaxRPM(): number {
    return this.port.maxRpm;
  }
  getAchieveableMaxTicksPerSecond(): number {
    return ((this.port.maxRpm * this.port.ticksPerRev) / 60) * 0.85;
  }
  getGearing(): number {
    return 1;
  }
}

export abstract class DcMotor extends DcMotorSimple {
  static RunMode = RunMode;
  static ZeroPowerBehavior = ZeroPowerBehavior;
}

export abstract class DcMotorEx extends DcMotor {}

export class DcMotorController {
  constructor(private readonly port: MotorPort) {}
  getMotorPower(_p: number): number {
    return this.port.power;
  }
}

/** DcMotorImplEx over a REV hub motor port. */
export class DcMotorImplEx extends DcMotorEx {
  private direction: Direction = Direction.FORWARD;
  constructor(readonly port: MotorPort) {
    super(port);
  }
  private sign(): number {
    return this.direction === Direction.REVERSE ? -1 : 1;
  }

  setDirection(d: Direction): void {
    this.direction = d;
  }
  getDirection(): Direction {
    return this.direction;
  }
  setPower(power: number): void {
    const p = this.port;
    power = Math.max(-1, Math.min(1, power));
    if (Number.isNaN(power)) throw new IllegalArgumentException("power must be a number");
    p.power = power * this.sign();
    p.velocityCommand = false;
    // the controller skips writes that would not change the hub's power
    if (p.power === p.lastPowerSent) return;
    p.lastPowerSent = p.power;
    write(p.hub);
  }
  getPower(): number {
    const p = this.port;
    read(p.hub);
    if (p.velocityCommand) {
      const max = (p.maxRpm * p.ticksPerRev) / 60 * 0.85;
      return max > 0 ? Math.max(-1, Math.min(1, p.velocityTarget / max)) * this.sign() : 0;
    }
    return p.power * this.sign();
  }
  setMode(mode: RunMode): void {
    const p = this.port;
    const m = mode.name() as MotorPort["mode"];
    // LynxDcMotorController refuses RUN_TO_POSITION until a target position has been set
    if (m === "RUN_TO_POSITION" && !p.targetPositionSet) throw new TargetPositionNotSetException();
    if (m === "STOP_AND_RESET_ENCODER") {
      p.encoderOffset = p.rawTicks;
      p.power = 0;
      p.velocityCommand = false;
    }
    if (p.mode !== m) p.modeGeneration++;
    p.mode = m;
    p.lastPowerSent = Number.NaN;
    write(p.hub);
  }
  getMode(): RunMode {
    return RunMode.valueOf(this.port.mode);
  }
  setZeroPowerBehavior(z: ZeroPowerBehavior): void {
    this.port.zeroPower = z.name() as MotorPort["zeroPower"];
    write(this.port.hub);
  }
  getZeroPowerBehavior(): ZeroPowerBehavior {
    return ZeroPowerBehavior.valueOf(this.port.zeroPower);
  }
  setPowerFloat(): void {
    this.setZeroPowerBehavior(ZeroPowerBehavior.FLOAT);
    this.setPower(0);
  }
  getPowerFloat(): boolean {
    return this.port.zeroPower === "FLOAT" && this.port.power === 0;
  }
  setTargetPosition(pos: number): void {
    this.port.targetPosition = Math.trunc(pos) * this.sign();
    this.port.targetPositionSet = true;
    write(this.port.hub);
  }
  getTargetPosition(): number {
    return this.port.targetPosition * this.sign();
  }
  isBusy(): boolean {
    const p = this.port;
    read(p.hub);
    if (p.mode !== "RUN_TO_POSITION") return false;
    return Math.abs(encoderPosition(p) - p.targetPosition) > p.targetTolerance;
  }
  getCurrentPosition(): number {
    return bulkRead(this.port.hub, `pos${this.port.port}`, () => encoderPosition(this.port)) * this.sign();
  }
  getPortNumber(): number {
    return this.port.port;
  }
  getController(): DcMotorController {
    return new DcMotorController(this.port);
  }
  getMotorType(): MotorConfigurationType {
    return new MotorConfigurationType(this.port);
  }

  // ---- DcMotorEx
  setMotorEnable(): void {
    this.port.enabled = true;
    this.port.lastPowerSent = Number.NaN;
    write(this.port.hub);
  }
  setMotorDisable(): void {
    this.port.enabled = false;
    write(this.port.hub);
  }
  isMotorEnabled(): boolean {
    read(this.port.hub);
    return this.port.enabled;
  }
  /** setVelocity(ticksPerSecond) or setVelocity(angularRate, AngleUnit). */
  setVelocity(v: number, unit?: { toDegrees(x: number): number } | null): void {
    const p = this.port;
    let tps = v;
    if (unit) tps = (unit.toDegrees(v) / 360) * p.ticksPerRev;
    // LynxDcMotorController: a velocity command puts the motor in RUN_USING_ENCODER unless it is
    // in RUN_TO_POSITION (where it limits speed).
    if (p.mode !== "RUN_TO_POSITION" && p.mode !== "RUN_USING_ENCODER") {
      p.mode = "RUN_USING_ENCODER";
      p.modeGeneration++;
    }
    p.velocityTarget = Math.max(-32767, Math.min(32767, Math.round(tps * this.sign())));
    p.velocityCommand = true;
    p.lastPowerSent = Number.NaN;
    write(p.hub);
  }
  getVelocity(unit?: { fromDegrees(x: number): number } | null): number {
    const p = this.port;
    const tps = bulkRead(p.hub, `vel${p.port}`, () => p.velocityTps) * this.sign();
    if (unit) return unit.fromDegrees((tps / p.ticksPerRev) * 360);
    return tps;
  }
  setPIDFCoefficients(mode: RunMode, c: PIDFCoefficients): void {
    const p = this.port;
    if (mode === RunMode.RUN_USING_ENCODER) p.velocityPidf = { p: c.p, i: c.i, d: c.d, f: c.f };
    else if (mode === RunMode.RUN_TO_POSITION) p.positionPidf = { p: c.p, i: c.i, d: c.d, f: c.f };
    else throw new IllegalArgumentException(`setPIDFCoefficients(${mode.name()}) is not supported`);
    write(p.hub);
  }
  setPIDCoefficients(mode: RunMode, c: PIDCoefficients): void {
    const old = this.getPIDFCoefficients(mode);
    this.setPIDFCoefficients(mode, new PIDFCoefficients(c.p, c.i, c.d, old.f));
  }
  setVelocityPIDFCoefficients(p: number, i: number, d: number, f: number): void {
    this.setPIDFCoefficients(RunMode.RUN_USING_ENCODER, new PIDFCoefficients(p, i, d, f));
  }
  setPositionPIDFCoefficients(p: number): void {
    this.setPIDFCoefficients(RunMode.RUN_TO_POSITION, new PIDFCoefficients(p, 0, 0, 0));
  }
  getPIDFCoefficients(mode: RunMode): PIDFCoefficients {
    read(this.port.hub);
    const c = mode === RunMode.RUN_TO_POSITION ? this.port.positionPidf : this.port.velocityPidf;
    return new PIDFCoefficients(c.p, c.i, c.d, c.f);
  }
  setTargetPositionTolerance(t: number): void {
    this.port.targetTolerance = t;
    write(this.port.hub);
  }
  getTargetPositionTolerance(): number {
    return this.port.targetTolerance;
  }
  getCurrent(unit?: unknown): number {
    read(this.port.hub);
    const a = this.port.current;
    return unit && (unit as JEnum).name?.() === "MILLIAMPS" ? a * 1000 : a;
  }
  getCurrentAlert(_unit?: unknown): number {
    return this.port.currentAlert;
  }
  setCurrentAlert(a: number, _unit?: unknown): void {
    this.port.currentAlert = a;
  }
  isOverCurrent(): boolean {
    read(this.port.hub);
    return this.port.currentAlert > 0 && this.port.current > this.port.currentAlert;
  }
}

/** com.qualcomm.robotcore.exception.TargetPositionNotSetException */
export class TargetPositionNotSetException extends RuntimeException {
  constructor() {
    super("Failed to enable motor. You must set a target position before switching to RUN_TO_POSITION mode");
  }
}

export abstract class CRServo extends DcMotorSimple {}

export class CRServoImpl extends CRServo {
  private direction: Direction = Direction.FORWARD;
  constructor(readonly port: CrServoPort) {
    super(port);
  }
  setDirection(d: Direction): void {
    this.direction = d;
  }
  getDirection(): Direction {
    return this.direction;
  }
  setPower(p: number): void {
    p = Math.max(-1, Math.min(1, p));
    this.port.power = this.direction === Direction.REVERSE ? -p : p;
    write(this.port.hub);
  }
  getPower(): number {
    return this.direction === Direction.REVERSE ? -this.port.power : this.port.power;
  }
  getPortNumber(): number {
    return this.port.port;
  }
}

export abstract class Servo extends HardwareDevice {
  static Direction = ServoDirection;
  static MIN_POSITION = 0.0;
  static MAX_POSITION = 1.0;
}

/** ServoImpl: direction and scaleRange are applied in the SDK. */
export class ServoImpl extends Servo {
  private direction: ServoDirection = ServoDirection.FORWARD;
  private limitLo = 0;
  private limitHi = 1;
  constructor(readonly port: ServoPort) {
    super(port);
  }
  setDirection(d: ServoDirection): void {
    this.direction = d;
  }
  getDirection(): ServoDirection {
    return this.direction;
  }
  setPosition(position: number): void {
    position = Math.max(0, Math.min(1, position));
    if (this.direction === ServoDirection.REVERSE) position = 1 - position;
    const scaled = this.limitLo + position * (this.limitHi - this.limitLo);
    const p = this.port;
    // LynxServoController caches the last commanded position: repeated identical writes are free.
    if (p.commanded === scaled && p.pwmEnabled) return;
    p.commanded = scaled;
    p.pwmEnabled = true;
    write(p.hub);
  }
  getPosition(): number {
    const p = this.port;
    if (p.commanded === null) return Number.NaN;
    let pos = (p.commanded - this.limitLo) / (this.limitHi - this.limitLo);
    if (this.direction === ServoDirection.REVERSE) pos = 1 - pos;
    return Math.max(0, Math.min(1, pos));
  }
  scaleRange(min: number, max: number): void {
    if (!(min >= 0 && min < max && max <= 1)) throw new IllegalArgumentException("scaleRange: min and max must be in [0,1] with min < max");
    this.limitLo = min;
    this.limitHi = max;
  }
  getPortNumber(): number {
    return this.port.port;
  }
}

export abstract class VoltageSensor extends HardwareDevice {
  abstract getVoltage(): number;
}

export class VoltageSensorImpl extends VoltageSensor {
  constructor(readonly port: VoltagePort) {
    super(port);
  }
  getVoltage(): number {
    read(this.port.hub);
    return this.port.hub.voltage;
  }
}

export abstract class DigitalChannel extends HardwareDevice {
  static Mode = DigitalChannelMode;
}

export class DigitalChannelImpl extends DigitalChannel {
  constructor(readonly port: DigitalPort) {
    super(port);
  }
  getState(): boolean {
    return bulkRead(this.port.hub, `dig${this.port.name}`, () => (this.port.state ? 1 : 0)) === 1;
  }
  setState(s: boolean): void {
    if (this.port.mode === "OUTPUT") this.port.state = s;
    write(this.port.hub);
  }
  setMode(m: DigitalChannelMode): void {
    this.port.mode = m.name() as DigitalPort["mode"];
    write(this.port.hub);
  }
  getMode(): DigitalChannelMode {
    return DigitalChannelMode.valueOf(this.port.mode);
  }
}

// ------------------------------------------------------------------------------- distance sensor

/**
 * com.qualcomm.robotcore.hardware.DistanceSensor, as the REV 2m Distance Sensor implements it:
 * each read is an I2C transaction through the hub (~1.5x a normal one).
 */
export abstract class DistanceSensor extends HardwareDevice {}

export class DistanceSensorImpl extends DistanceSensor {
  constructor(readonly port: DistancePort) {
    super(port);
  }
  getDistance(unit: { fromMm(v: number): number }): number {
    host().charge(this.port.hub.transaction * 1.5);
    return unit.fromMm(this.port.distanceMm);
  }
}

// ------------------------------------------------------------------------------- IMU

export class LogoFacingDirection extends JEnum {
  static readonly UP = new LogoFacingDirection("UP", 0);
  static readonly DOWN = new LogoFacingDirection("DOWN", 1);
  static readonly FORWARD = new LogoFacingDirection("FORWARD", 2);
  static readonly BACKWARD = new LogoFacingDirection("BACKWARD", 3);
  static readonly LEFT = new LogoFacingDirection("LEFT", 4);
  static readonly RIGHT = new LogoFacingDirection("RIGHT", 5);
  static values(): LogoFacingDirection[] {
    return [this.UP, this.DOWN, this.FORWARD, this.BACKWARD, this.LEFT, this.RIGHT];
  }
  static valueOf(n: string): LogoFacingDirection {
    return enumValueOf(LogoFacingDirection.values(), n);
  }
}
export class UsbFacingDirection extends JEnum {
  static readonly UP = new UsbFacingDirection("UP", 0);
  static readonly DOWN = new UsbFacingDirection("DOWN", 1);
  static readonly FORWARD = new UsbFacingDirection("FORWARD", 2);
  static readonly BACKWARD = new UsbFacingDirection("BACKWARD", 3);
  static readonly LEFT = new UsbFacingDirection("LEFT", 4);
  static readonly RIGHT = new UsbFacingDirection("RIGHT", 5);
  static values(): UsbFacingDirection[] {
    return [this.UP, this.DOWN, this.FORWARD, this.BACKWARD, this.LEFT, this.RIGHT];
  }
  static valueOf(n: string): UsbFacingDirection {
    return enumValueOf(UsbFacingDirection.values(), n);
  }
}

export abstract class ImuOrientationOnRobot {}

export class RevHubOrientationOnRobot extends ImuOrientationOnRobot {
  static LogoFacingDirection = LogoFacingDirection;
  static UsbFacingDirection = UsbFacingDirection;
  constructor(
    readonly logo: LogoFacingDirection,
    readonly usb: UsbFacingDirection,
  ) {
    super();
    const axis = (n: string) => (n === "UP" || n === "DOWN" ? "z" : n === "FORWARD" || n === "BACKWARD" ? "x" : "y");
    if (axis(logo.name()) === axis(usb.name()))
      throw new IllegalArgumentException(`${logo.name()} and ${usb.name()} are not perpendicular: invalid hub orientation`);
  }
}

class ImuParameters {
  constructor(readonly orientation: ImuOrientationOnRobot) {}
}

export class YawPitchRollAngles {
  constructor(
    private readonly unit: AngleUnitLike,
    private readonly yaw: number,
    private readonly pitch: number,
    private readonly roll: number,
    private readonly acquisitionTime: number,
  ) {}
  getYaw(unit?: AngleUnitLike): number {
    return convertAngle(this.yaw, this.unit, unit ?? this.unit);
  }
  getPitch(unit?: AngleUnitLike): number {
    return convertAngle(this.pitch, this.unit, unit ?? this.unit);
  }
  getRoll(unit?: AngleUnitLike): number {
    return convertAngle(this.roll, this.unit, unit ?? this.unit);
  }
  getAcquisitionTime(): number {
    return this.acquisitionTime;
  }
}

export class AngularVelocity {
  constructor(
    public unit: AngleUnitLike,
    public xRotationRate: number,
    public yRotationRate: number,
    public zRotationRate: number,
    public acquisitionTime: number,
  ) {}
}

export interface AngleUnitLike {
  name(): string;
}

function convertAngle(v: number, from: AngleUnitLike, to: AngleUnitLike): number {
  if (from.name() === to.name()) return v;
  return to.name() === "DEGREES" ? (v * 180) / Math.PI : (v * Math.PI) / 180;
}

/** Normalises radians to [-pi, pi). */
export function normRad(a: number): number {
  let x = a % (2 * Math.PI);
  if (x >= Math.PI) x -= 2 * Math.PI;
  if (x < -Math.PI) x += 2 * Math.PI;
  return x;
}

export abstract class IMU extends HardwareDevice {
  static Parameters = ImuParameters;
}

export class BHI260IMU extends IMU {
  private radians: AngleUnitLike = { name: () => "RADIANS" };
  constructor(readonly port: ImuPort) {
    super(port);
  }
  initialize(_params: ImuParameters): boolean {
    // initialisation takes ~ 0.1 s on the BHI260
    host().charge(0.1);
    this.port.initialized = true;
    return true;
  }
  resetYaw(): void {
    write(this.port.hub);
    this.port.yawZero = this.port.yaw + this.port.drift;
  }
  getRobotYawPitchRollAngles(): YawPitchRollAngles {
    read(this.port.hub);
    const p = this.port;
    const yaw = normRad(p.yaw + p.drift - p.yawZero);
    return new YawPitchRollAngles(this.radians, yaw, p.pitch, p.roll, Math.round(host().time() * 1e9));
  }
  getRobotAngularVelocity(unit: AngleUnitLike): AngularVelocity {
    read(this.port.hub);
    const z = unit.name() === "DEGREES" ? (this.port.yawRate * 180) / Math.PI : this.port.yawRate;
    return new AngularVelocity(unit, 0, 0, z, Math.round(host().time() * 1e9));
  }
}

// ------------------------------------------------------------------------------- Lynx module

export class LynxModule extends HardwareDevice {
  static BulkCachingMode = BulkCachingMode;
  constructor(
    readonly hub: Hub,
    port: VoltagePort,
  ) {
    super(port);
  }
  setBulkCachingMode(m: BulkCachingMode): void {
    this.hub.bulkMode = m.name() as Hub["bulkMode"];
    this.hub.bulkValid = false;
    this.hub.bulkRead.clear();
  }
  clearBulkCache(): void {
    this.hub.bulkValid = false;
    this.hub.bulkRead.clear();
  }
  getInputVoltage(_unit?: unknown): number {
    read(this.hub);
    return this.hub.voltage;
  }
}

// ------------------------------------------------------------------------------- goBILDA Pinpoint

class PinpointPods extends JEnum {
  static readonly goBILDA_SWINGARM_POD = new PinpointPods("goBILDA_SWINGARM_POD", 0);
  static readonly goBILDA_4_BAR_POD = new PinpointPods("goBILDA_4_BAR_POD", 1);
  static values(): PinpointPods[] {
    return [this.goBILDA_SWINGARM_POD, this.goBILDA_4_BAR_POD];
  }
  static valueOf(n: string): PinpointPods {
    return enumValueOf(PinpointPods.values(), n);
  }
}
class PinpointEncoderDirection extends JEnum {
  static readonly FORWARD = new PinpointEncoderDirection("FORWARD", 0);
  static readonly REVERSED = new PinpointEncoderDirection("REVERSED", 1);
  static values(): PinpointEncoderDirection[] {
    return [this.FORWARD, this.REVERSED];
  }
  static valueOf(n: string): PinpointEncoderDirection {
    return enumValueOf(PinpointEncoderDirection.values(), n);
  }
}
class PinpointDeviceStatus extends JEnum {
  static readonly NOT_READY = new PinpointDeviceStatus("NOT_READY", 0);
  static readonly READY = new PinpointDeviceStatus("READY", 1);
  static readonly CALIBRATING = new PinpointDeviceStatus("CALIBRATING", 2);
  static readonly FAULT_X_POD_NOT_DETECTED = new PinpointDeviceStatus("FAULT_X_POD_NOT_DETECTED", 3);
  static readonly FAULT_Y_POD_NOT_DETECTED = new PinpointDeviceStatus("FAULT_Y_POD_NOT_DETECTED", 4);
  static readonly FAULT_NO_PODS_DETECTED = new PinpointDeviceStatus("FAULT_NO_PODS_DETECTED", 5);
  static readonly FAULT_IMU_RUNAWAY = new PinpointDeviceStatus("FAULT_IMU_RUNAWAY", 6);
  static readonly FAULT_BAD_READ = new PinpointDeviceStatus("FAULT_BAD_READ", 7);
  static values(): PinpointDeviceStatus[] {
    return [this.NOT_READY, this.READY, this.CALIBRATING, this.FAULT_X_POD_NOT_DETECTED, this.FAULT_Y_POD_NOT_DETECTED, this.FAULT_NO_PODS_DETECTED, this.FAULT_IMU_RUNAWAY, this.FAULT_BAD_READ];
  }
  static valueOf(n: string): PinpointDeviceStatus {
    return enumValueOf(PinpointDeviceStatus.values(), n);
  }
}
class PinpointReadData extends JEnum {
  static readonly ONLY_UPDATE_HEADING = new PinpointReadData("ONLY_UPDATE_HEADING", 0);
  static values(): PinpointReadData[] {
    return [this.ONLY_UPDATE_HEADING];
  }
}

interface DistanceUnitLike {
  toMm(v: number): number;
  fromMm(v: number): number;
}

export class GoBildaPinpointDriver extends HardwareDevice {
  static GoBildaOdometryPods = PinpointPods;
  static EncoderDirection = PinpointEncoderDirection;
  static DeviceStatus = PinpointDeviceStatus;
  static ReadData = PinpointReadData;
  constructor(readonly port: PinpointPort) {
    super(port);
  }
  private i2c(): void {
    // one I2C bulk read/write through the hub (~1.5x a normal transaction)
    host().charge(this.port.hub.transaction * 1.5);
  }
  update(_data?: PinpointReadData): void {
    this.i2c();
  }
  setOffsets(x: number, y: number, unit?: DistanceUnitLike): void {
    this.port.offsetX = unit ? unit.toMm(x) : x;
    this.port.offsetY = unit ? unit.toMm(y) : y;
    this.i2c();
  }
  setEncoderResolution(r: number | PinpointPods, unit?: DistanceUnitLike): void {
    if (r instanceof PinpointPods) this.port.ticksPerMm = r === PinpointPods.goBILDA_SWINGARM_POD ? 13.26291192 : 19.89436789;
    else this.port.ticksPerMm = unit ? r / unit.toMm(1) : r;
    this.i2c();
  }
  setEncoderDirections(x: PinpointEncoderDirection, y: PinpointEncoderDirection): void {
    this.port.dirX = x === PinpointEncoderDirection.FORWARD ? 1 : -1;
    this.port.dirY = y === PinpointEncoderDirection.FORWARD ? 1 : -1;
    this.i2c();
  }
  setYawScalar(s: number): void {
    this.port.yawScalar = s;
    this.i2c();
  }
  resetPosAndIMU(): void {
    this.port.pendingReset = true;
    this.i2c();
    // the IMU calibrates for ~0.25 s after a reset
    host().charge(0.25);
  }
  recalibrateIMU(): void {
    this.i2c();
    host().charge(0.25);
  }
  setPosition(pose: Pose2DLike): void {
    this.port.pendingSet = { x: pose.getX(MM), y: pose.getY(MM), h: pose.getHeading(RAD) };
    this.i2c();
  }
  setPosX(x: number, unit: DistanceUnitLike): void {
    this.port.pendingSet = { x: unit.toMm(x), y: this.port.y, h: this.port.h };
    this.i2c();
  }
  setPosY(y: number, unit: DistanceUnitLike): void {
    this.port.pendingSet = { x: this.port.x, y: unit.toMm(y), h: this.port.h };
    this.i2c();
  }
  setHeading(h: number, unit: AngleUnitLike): void {
    this.port.pendingSet = { x: this.port.x, y: this.port.y, h: unit.name() === "DEGREES" ? (h * Math.PI) / 180 : h };
    this.i2c();
  }
  getPosition(): Pose2DLike {
    return makePose2D(this.port.x, this.port.y, this.port.h);
  }
  getPosX(unit?: DistanceUnitLike): number {
    return unit ? unit.fromMm(this.port.x) : this.port.x;
  }
  getPosY(unit?: DistanceUnitLike): number {
    return unit ? unit.fromMm(this.port.y) : this.port.y;
  }
  getHeading(unit?: AngleUnitLike): number {
    return unit && unit.name() === "DEGREES" ? (this.port.h * 180) / Math.PI : this.port.h;
  }
  getVelX(unit?: DistanceUnitLike): number {
    return unit ? unit.fromMm(this.port.vx) : this.port.vx;
  }
  getVelY(unit?: DistanceUnitLike): number {
    return unit ? unit.fromMm(this.port.vy) : this.port.vy;
  }
  getHeadingVelocity(unit?: AngleUnitLike): number {
    return unit && unit.name() === "DEGREES" ? (this.port.vh * 180) / Math.PI : this.port.vh;
  }
  getEncoderX(): number {
    return Math.round(this.port.encX);
  }
  getEncoderY(): number {
    return Math.round(this.port.encY);
  }
  getDeviceStatus(): PinpointDeviceStatus {
    return PinpointDeviceStatus.valueOf(this.port.status);
  }
  getLoopTime(): number {
    return 650;
  }
  getFrequency(): number {
    return 1500;
  }
}

export interface Pose2DLike {
  getX(u: DistanceUnitLike): number;
  getY(u: DistanceUnitLike): number;
  getHeading(u: AngleUnitLike): number;
}

const MM: DistanceUnitLike & { name(): string } = { toMm: (v) => v, fromMm: (v) => v, name: () => "MM" };
const RAD: AngleUnitLike = { name: () => "RADIANS" };

/** Pose2D factory, set by util.ts to avoid a circular import. */
export let makePose2D: (xMm: number, yMm: number, hRad: number) => Pose2DLike = () => {
  throw new Error("Pose2D not initialised");
};
export function setPose2DFactory(f: typeof makePose2D): void {
  makePose2D = f;
}

// ------------------------------------------------------------------------------- webcam

export abstract class WebcamName extends HardwareDevice {}

export class WebcamNameImpl extends WebcamName {
  constructor(readonly port: CameraPort) {
    super(port);
  }
}

// ------------------------------------------------------------------------------- gamepad

export class Gamepad {
  left_stick_x = 0;
  left_stick_y = 0;
  right_stick_x = 0;
  right_stick_y = 0;
  left_trigger = 0;
  right_trigger = 0;
  a = false;
  b = false;
  x = false;
  y = false;
  left_bumper = false;
  right_bumper = false;
  dpad_up = false;
  dpad_down = false;
  dpad_left = false;
  dpad_right = false;
  start = false;
  back = false;
  guide = false;
  left_stick_button = false;
  right_stick_button = false;
  /** Driver feedback has no effect in simulation. */
  rumble(..._a: unknown[]): void {}
  rumbleBlips(_n: number): void {}
  stopRumble(): void {}
  isRumbling(): boolean {
    return false;
  }
  setLedColor(..._a: unknown[]): void {}
}

// ------------------------------------------------------------------------------- hardware map

export class DeviceMapping<T> {
  constructor(private readonly items: [string, T][]) {}
  get(name: string): T {
    const d = this.items.find(([n]) => n === name);
    if (!d) throw new IllegalArgumentException(`Unable to find a hardware device with the name "${name}"`);
    return d[1];
  }
  iterator(): Iterator_<T> {
    return new Iterator_(this.items.map(([, d]) => d));
  }
  size(): number {
    return this.items.length;
  }
  [Symbol.iterator](): Iterator<T> {
    return this.items.map(([, d]) => d)[Symbol.iterator]();
  }
}

/** HardwareMap over the simulator's devices. Device objects are created once per name. */
export class HardwareMap {
  private readonly cache = new Map<string, HardwareDevice>();
  readonly voltageSensor: DeviceMapping<VoltageSensor>;
  readonly dcMotor: DeviceMapping<DcMotor>;
  readonly servo: DeviceMapping<Servo>;
  private readonly modules: LynxModule[] = [];

  constructor() {
    const all = [...host().devices()];
    for (const [name] of all) this.device(name);
    const of = <T>(cls: abstract new (...a: any[]) => T) =>
      new DeviceMapping<T>(
        [...this.cache].filter(([, d]) => d instanceof cls).map(([n, d]) => [n, d as unknown as T]),
      );
    this.voltageSensor = of(VoltageSensor);
    this.dcMotor = of(DcMotor);
    this.servo = of(Servo);
  }

  private device(name: string): HardwareDevice | undefined {
    const cached = this.cache.get(name);
    if (cached) return cached;
    const port = host().device(name);
    if (!port) return undefined;
    let d: HardwareDevice;
    switch (port.kind) {
      case "motor":
        d = new DcMotorImplEx(port);
        break;
      case "servo":
        d = new ServoImpl(port);
        break;
      case "crservo":
        d = new CRServoImpl(port);
        break;
      case "digital":
        d = new DigitalChannelImpl(port);
        break;
      case "distance":
        d = new DistanceSensorImpl(port);
        break;
      case "voltage":
        d = new LynxModule(port.hub, port);
        this.modules.push(d as LynxModule);
        // the hub is also the voltage sensor
        this.cache.set(name + "#voltage", new VoltageSensorImpl(port));
        break;
      case "imu":
        d = new BHI260IMU(port);
        break;
      case "pinpoint":
        d = new GoBildaPinpointDriver(port);
        break;
      case "camera":
        d = new WebcamNameImpl(port);
        break;
    }
    this.cache.set(name, d);
    return d;
  }

  get<T>(cls: abstract new (...a: any[]) => T, name: string): T {
    const d = this.device(name);
    const want = (cls as any).name as string;
    if (!d) throw new IllegalArgumentException(`Unable to find a hardware device with name "${name}" and type ${want}`);
    if (d instanceof cls) return d as T;
    const alt = this.cache.get(name + "#voltage");
    if (alt && alt instanceof cls) return alt as T;
    throw new IllegalArgumentException(`Unable to find a hardware device with name "${name}" and type ${want}`);
  }

  tryGet<T>(cls: abstract new (...a: any[]) => T, name: string): T | null {
    try {
      return this.get(cls, name);
    } catch {
      return null;
    }
  }

  getAll<T>(cls: abstract new (...a: any[]) => T): ArrayList<T> {
    const out: T[] = [];
    for (const d of this.cache.values()) if (d instanceof cls) out.push(d as T);
    return new ArrayList(out);
  }
}
