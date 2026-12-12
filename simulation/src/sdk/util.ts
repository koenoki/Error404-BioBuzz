/** Utilities, telemetry, navigation units and java.lang system classes backed by simulation time. */
import { ArrayIndexOutOfBoundsException, Exception, IllegalArgumentException, JEnum, NullPointerException, objToString, Boxed, format, formatWithLocale } from "../translator/runtime.ts";
import { host, parentOf } from "./host.ts";
import { enumValueOf, setPose2DFactory, YawPitchRollAngles } from "./hardware.ts";

// ------------------------------------------------------------------------------- ElapsedTime

class Resolution extends JEnum {
  static readonly SECONDS = new Resolution("SECONDS", 0);
  static readonly MILLISECONDS = new Resolution("MILLISECONDS", 1);
  static values(): Resolution[] {
    return [Resolution.SECONDS, Resolution.MILLISECONDS];
  }
  static valueOf(n: string): Resolution {
    return enumValueOf(Resolution.values(), n);
  }
}

export class ElapsedTime {
  static Resolution = Resolution;
  private start: number;
  private readonly resolution: Resolution;
  constructor(arg?: Resolution | number) {
    this.resolution = arg instanceof Resolution ? arg : Resolution.SECONDS;
    this.start = typeof arg === "number" ? arg / 1e9 : host().time();
  }
  reset(): void {
    this.start = host().time();
  }
  time(unit?: { name(): string }): number {
    const s = host().time() - this.start;
    if (unit) return unit.name() === "MILLISECONDS" ? s * 1000 : unit.name() === "SECONDS" ? s : s;
    return this.resolution === Resolution.SECONDS ? s : s * 1000;
  }
  seconds(): number {
    return host().time() - this.start;
  }
  milliseconds(): number {
    return (host().time() - this.start) * 1000;
  }
  nanoseconds(): number {
    return Math.round((host().time() - this.start) * 1e9);
  }
  startTime(): number {
    return this.resolution === Resolution.SECONDS ? this.start : this.start * 1000;
  }
  startTimeNanoseconds(): number {
    return Math.round(this.start * 1e9);
  }
  now(unit?: { name(): string }): number {
    const t = host().time();
    return unit?.name() === "MILLISECONDS" ? t * 1000 : t;
  }
  getResolution(): Resolution {
    return this.resolution;
  }
  toString(): string {
    return format("%.4f seconds", this.seconds());
  }
}

// ------------------------------------------------------------------------------- Range, RobotLog

export class Range {
  static clip(v: number, lo: number, hi: number): number {
    return v < lo ? lo : v > hi ? hi : v;
  }
  static scale(n: number, x1: number, x2: number, y1: number, y2: number): number {
    const a = (y1 - y2) / (x1 - x2);
    const b = y1 - x1 * (y1 - y2) / (x1 - x2);
    return a * n + b;
  }
  static throwIfRangeIsInvalid(v: number, lo: number, hi: number): void {
    if (v < lo || v > hi) throw new IllegalArgumentException(format("number %f is invalid; valid ranges are %f..%f", v, lo, hi));
  }
}

export class RobotLog {
  static d(fmt: string, ...a: unknown[]): void {
    host().log("D", a.length ? format(fmt, ...a) : objToString(fmt));
  }
  static i(fmt: string, ...a: unknown[]): void {
    host().log("I", a.length ? format(fmt, ...a) : objToString(fmt));
  }
  static w(fmt: string, ...a: unknown[]): void {
    host().log("W", a.length ? format(fmt, ...a) : objToString(fmt));
  }
  static e(fmt: string, ...a: unknown[]): void {
    host().log("E", a.length ? format(fmt, ...a) : objToString(fmt));
  }
  static v(fmt: string, ...a: unknown[]): void {
    host().log("V", a.length ? format(fmt, ...a) : objToString(fmt));
  }
}

// ------------------------------------------------------------------------------- Telemetry

class DisplayFormat extends JEnum {
  static readonly CLASSIC = new DisplayFormat("CLASSIC", 0);
  static readonly MONOSPACE = new DisplayFormat("MONOSPACE", 1);
  static readonly HTML = new DisplayFormat("HTML", 2);
  static values(): DisplayFormat[] {
    return [this.CLASSIC, this.MONOSPACE, this.HTML];
  }
}

function valueText(v: unknown): string {
  return v instanceof Boxed ? v.toString() : objToString(v);
}

export class TelemetryItem {
  constructor(
    private readonly t: Telemetry,
    public caption: string,
    public value: string,
  ) {}
  setValue(v: unknown, ...args: unknown[]): TelemetryItem {
    this.value = args.length ? format(String(v), ...args) : valueText(v);
    return this;
  }
  addData(caption: string, v: unknown, ...args: unknown[]): TelemetryItem {
    return this.t.addData(caption, v, ...args);
  }
  setRetained(_r: boolean): TelemetryItem {
    return this;
  }
}

class TelemetryLine {
  constructor(
    private readonly t: Telemetry,
    public text: string,
  ) {}
  addData(caption: string, v: unknown, ...args: unknown[]): TelemetryItem {
    return this.t.addData(caption, v, ...args);
  }
}

class TelemetryLog {
  readonly entries: string[] = [];
  private capacity = 9;
  add(fmt: string, ...args: unknown[]): void {
    this.entries.push(args.length ? format(fmt, ...args) : fmt);
    while (this.entries.length > this.capacity) this.entries.shift();
  }
  clear(): void {
    this.entries.length = 0;
  }
  setCapacity(n: number): void {
    this.capacity = n;
  }
}

/** Driver Station telemetry: update() transmits at most every msTransmissionInterval. */
export class Telemetry {
  static Item = TelemetryItem;
  static Line = TelemetryLine;
  static Log = TelemetryLog;
  static DisplayFormat = DisplayFormat;
  private items: (TelemetryItem | TelemetryLine)[] = [];
  private autoClear = true;
  private interval = 0.25;
  private lastSent = -Infinity;
  private readonly logImpl = new TelemetryLog();

  addData(caption: string, value: unknown, ...args: unknown[]): TelemetryItem {
    const text = args.length ? format(String(value), ...args) : valueText(value);
    const it = new TelemetryItem(this, caption, text);
    this.items.push(it);
    return it;
  }
  addLine(text = ""): TelemetryLine {
    const l = new TelemetryLine(this, text);
    this.items.push(l);
    return l;
  }
  update(): boolean {
    const h = host();
    h.charge(h.costs.telemetry);
    const now = h.time();
    let sent = false;
    if (now - this.lastSent >= this.interval) {
      h.telemetry({ t: now, lines: [...this.render(), ...this.logImpl.entries] });
      this.lastSent = now;
      sent = true;
    }
    if (this.autoClear) this.items = [];
    return sent;
  }
  render(): string[] {
    return this.items.map((i) => (i instanceof TelemetryItem ? `${i.caption} : ${i.value}` : i.text));
  }
  clear(): void {
    this.items = [];
  }
  clearAll(): void {
    this.items = [];
    this.logImpl.clear();
  }
  setAutoClear(b: boolean): void {
    this.autoClear = b;
  }
  isAutoClear(): boolean {
    return this.autoClear;
  }
  speak(_t: string): void {}
  setMsTransmissionInterval(ms: number): void {
    this.interval = ms / 1000;
  }
  getMsTransmissionInterval(): number {
    return Math.round(this.interval * 1000);
  }
  log(): TelemetryLog {
    return this.logImpl;
  }
  setDisplayFormat(_f: DisplayFormat): void {}
  /** Flush the pending frame regardless of the interval (end of OpMode). */
  flush(): void {
    if (this.items.length) host().telemetry({ t: host().time(), lines: [...this.render(), ...this.logImpl.entries] });
  }
}

// ------------------------------------------------------------------------------- units

export class AngleUnit extends JEnum {
  static readonly DEGREES = new AngleUnit("DEGREES", 0);
  static readonly RADIANS = new AngleUnit("RADIANS", 1);
  static values(): AngleUnit[] {
    return [AngleUnit.DEGREES, AngleUnit.RADIANS];
  }
  static valueOf(n: string): AngleUnit {
    return enumValueOf(AngleUnit.values(), n);
  }
  static normalizeRadians(r: number): number {
    let x = r;
    while (x >= Math.PI) x -= 2 * Math.PI;
    while (x < -Math.PI) x += 2 * Math.PI;
    return x;
  }
  static normalizeDegrees(d: number): number {
    let x = d;
    while (x >= 180) x -= 360;
    while (x < -180) x += 360;
    return x;
  }
  fromRadians(r: number): number {
    return this === AngleUnit.DEGREES ? (r * 180) / Math.PI : r;
  }
  fromDegrees(d: number): number {
    return this === AngleUnit.RADIANS ? (d * Math.PI) / 180 : d;
  }
  toRadians(v: number): number {
    return this === AngleUnit.DEGREES ? (v * Math.PI) / 180 : v;
  }
  toDegrees(v: number): number {
    return this === AngleUnit.RADIANS ? (v * 180) / Math.PI : v;
  }
  normalize(v: number): number {
    return this === AngleUnit.DEGREES ? AngleUnit.normalizeDegrees(v) : AngleUnit.normalizeRadians(v);
  }
  fromUnit(u: AngleUnit, v: number): number {
    return u === this ? v : this === AngleUnit.DEGREES ? (v * 180) / Math.PI : (v * Math.PI) / 180;
  }
}

/** Angle units for rates and accumulated angles (no normalization). */
export class UnnormalizedAngleUnit extends JEnum {
  static readonly DEGREES = new UnnormalizedAngleUnit("DEGREES", 0);
  static readonly RADIANS = new UnnormalizedAngleUnit("RADIANS", 1);
  static values(): UnnormalizedAngleUnit[] {
    return [UnnormalizedAngleUnit.DEGREES, UnnormalizedAngleUnit.RADIANS];
  }
  static valueOf(n: string): UnnormalizedAngleUnit {
    return enumValueOf(UnnormalizedAngleUnit.values(), n);
  }
  fromRadians(r: number): number {
    return this === UnnormalizedAngleUnit.DEGREES ? (r * 180) / Math.PI : r;
  }
  fromDegrees(d: number): number {
    return this === UnnormalizedAngleUnit.RADIANS ? (d * Math.PI) / 180 : d;
  }
  toRadians(v: number): number {
    return this === UnnormalizedAngleUnit.DEGREES ? (v * Math.PI) / 180 : v;
  }
  toDegrees(v: number): number {
    return this === UnnormalizedAngleUnit.RADIANS ? (v * 180) / Math.PI : v;
  }
  getNormalized(): AngleUnit {
    return this === UnnormalizedAngleUnit.DEGREES ? AngleUnit.DEGREES : AngleUnit.RADIANS;
  }
}

/** Electric current units (DcMotorEx.getCurrent). */
export class CurrentUnit extends JEnum {
  static readonly AMPS = new CurrentUnit("AMPS", 0);
  static readonly MILLIAMPS = new CurrentUnit("MILLIAMPS", 1);
  static values(): CurrentUnit[] {
    return [CurrentUnit.AMPS, CurrentUnit.MILLIAMPS];
  }
  static valueOf(n: string): CurrentUnit {
    return enumValueOf(CurrentUnit.values(), n);
  }
  toAmps(v: number): number {
    return this === CurrentUnit.MILLIAMPS ? v / 1000 : v;
  }
  toMilliAmps(v: number): number {
    return this === CurrentUnit.AMPS ? v * 1000 : v;
  }
}

const MM_PER: Record<string, number> = { METER: 1000, CM: 10, MM: 1, INCH: 25.4 };

export class DistanceUnit extends JEnum {
  static readonly METER = new DistanceUnit("METER", 0);
  static readonly CM = new DistanceUnit("CM", 1);
  static readonly MM = new DistanceUnit("MM", 2);
  static readonly INCH = new DistanceUnit("INCH", 3);
  static values(): DistanceUnit[] {
    return [DistanceUnit.METER, DistanceUnit.CM, DistanceUnit.MM, DistanceUnit.INCH];
  }
  static valueOf(n: string): DistanceUnit {
    return enumValueOf(DistanceUnit.values(), n);
  }
  private get mm(): number {
    return MM_PER[this.name()]!;
  }
  fromMeters(v: number): number {
    return (v * 1000) / this.mm;
  }
  fromInches(v: number): number {
    return (v * 25.4) / this.mm;
  }
  fromCm(v: number): number {
    return (v * 10) / this.mm;
  }
  fromMm(v: number): number {
    return v / this.mm;
  }
  toMeters(v: number): number {
    return (v * this.mm) / 1000;
  }
  toInches(v: number): number {
    return (v * this.mm) / 25.4;
  }
  toCm(v: number): number {
    return (v * this.mm) / 10;
  }
  toMm(v: number): number {
    return v * this.mm;
  }
  fromUnit(u: DistanceUnit, v: number): number {
    return (v * u.mm) / this.mm;
  }
}

export class Pose2D {
  constructor(
    private readonly unit: DistanceUnit,
    private readonly x: number,
    private readonly y: number,
    private readonly angleUnit: AngleUnit,
    private readonly heading: number,
  ) {}
  // The SDK devices (GoBildaPinpointDriver.setPosition) ask in their own unit stand-ins (toMm/fromMm,
  // name()), which hardware.ts uses to avoid importing this file.
  getX(u: DistanceUnit | { fromMm(v: number): number }): number {
    return u instanceof DistanceUnit ? u.fromUnit(this.unit, this.x) : u.fromMm(this.unit.toMm(this.x));
  }
  getY(u: DistanceUnit | { fromMm(v: number): number }): number {
    return u instanceof DistanceUnit ? u.fromUnit(this.unit, this.y) : u.fromMm(this.unit.toMm(this.y));
  }
  getHeading(u: AngleUnit | { name(): string }): number {
    if (u instanceof AngleUnit) return u.fromUnit(this.angleUnit, this.heading);
    const rad = this.angleUnit.toRadians(this.heading);
    return u.name() === "DEGREES" ? (rad * 180) / Math.PI : rad;
  }
  toString(): string {
    return format("(%.3f %.3f)%s  %.3f%s", this.x, this.y, this.unit.name(), this.heading, this.angleUnit.name());
  }
}
setPose2DFactory((x, y, h) => new Pose2D(DistanceUnit.MM, x, y, AngleUnit.RADIANS, h));

export class Position {
  constructor(
    public unit: DistanceUnit = DistanceUnit.MM,
    public x = 0,
    public y = 0,
    public z = 0,
    public acquisitionTime = 0,
  ) {}
}

export class Pose3D {
  constructor(
    private readonly position: Position,
    private readonly orientation: YawPitchRollAngles,
  ) {}
  getPosition(): Position {
    return this.position;
  }
  getOrientation(): YawPitchRollAngles {
    return this.orientation;
  }
}

export class Size {
  constructor(
    private readonly w: number,
    private readonly h: number,
  ) {}
  getWidth(): number {
    return this.w;
  }
  getHeight(): number {
    return this.h;
  }
}

// ------------------------------------------------------------------------------- java.lang

export class JPrintStream {
  /** Text printed with print() since the last newline. */
  private pending = "";
  constructor(private readonly level: string) {}
  private emit(text: string): void {
    const lines = (this.pending + text).split("\n");
    this.pending = lines.pop()!;
    for (const l of lines) host().log(this.level, l);
  }
  println(x: unknown = ""): void {
    this.emit(valueText(x) + "\n");
  }
  print(x: unknown): void {
    this.emit(valueText(x));
  }
  printf(fmt: unknown, ...a: unknown[]): JPrintStream {
    this.emit(formatWithLocale(fmt, ...a));
    return this;
  }
  format(fmt: unknown, ...a: unknown[]): JPrintStream {
    return this.printf(fmt, ...a);
  }
  flush(): void {
    if (this.pending) host().log(this.level, this.pending);
    this.pending = "";
  }
}

export const JSystem = {
  currentTimeMillis: (): number => Math.floor(host().time() * 1000) + 1_800_000_000_000,
  /** System.arraycopy (overlapping copies within one array behave as if through a temporary copy). */
  arraycopy(src: unknown[], srcPos: number, dst: unknown[], dstPos: number, length: number): void {
    if (src === null || dst === null) throw new NullPointerException("arraycopy: null array");
    if (srcPos < 0 || dstPos < 0 || length < 0 || srcPos + length > src.length || dstPos + length > dst.length)
      throw new ArrayIndexOutOfBoundsException(`arraycopy: last source index ${srcPos + length} out of bounds for length ${src.length}`);
    const tmp = src.slice(srcPos, srcPos + length);
    for (let i = 0; i < length; i++) dst[dstPos + i] = tmp[i];
  },
  nanoTime: (): number => Math.round(host().time() * 1e9),
  out: new JPrintStream("OUT"),
  err: new JPrintStream("ERR"),
};

export class JThread {
  static sleep(ms: number): void {
    host().sleep(ms / 1000);
  }
  static yield(): void {
    host().charge(host().costs.check);
  }
  static currentThread(): JThread {
    return new JThread();
  }
  isInterrupted(): boolean {
    return host().stopRequested;
  }
  interrupt(): void {}
}

/**
 * java.util.Random, bit-exact: the same 48-bit linear congruential generator, so a seeded Random
 * gives the same sequence as on the robot. Unseeded instances draw their seed from the
 * simulator's RNG (deterministic per scenario seed).
 */
export class JRandom {
  private static readonly MULT = 0x5deece66dn;
  private static readonly MASK = (1n << 48n) - 1n;
  private seed = 0n;
  private nextNextGaussian: number | null = null;
  constructor(seed?: number) {
    this.setSeed(seed === undefined ? Math.floor(host().random() * 2 ** 48) : seed);
  }
  setSeed(seed: number): void {
    this.seed = (BigInt.asIntN(64, BigInt(Math.trunc(seed))) ^ JRandom.MULT) & JRandom.MASK;
    this.nextNextGaussian = null;
  }
  /** Java's next(bits): a signed 32-bit int. */
  private next(bits: number): number {
    this.seed = (this.seed * JRandom.MULT + 0xbn) & JRandom.MASK;
    return Number(BigInt.asIntN(32, this.seed >> BigInt(48 - bits)));
  }
  nextDouble(): number {
    return ((this.next(26) >>> 0) * 134217728 + (this.next(27) >>> 0)) * 2 ** -53;
  }
  nextFloat(): number {
    return Math.fround((this.next(24) >>> 0) / (1 << 24));
  }
  nextInt(bound?: number): number {
    if (bound === undefined) return this.next(32);
    if (bound <= 0) throw new IllegalArgumentException("bound must be positive");
    let r = this.next(31);
    const m = bound - 1;
    if ((bound & m) === 0) return Number((BigInt(bound) * BigInt(r)) >> 31n);
    for (let u = r; u - (r = u % bound) + m > 2147483647 || u - r + m < 0; u = this.next(31));
    return r;
  }
  nextLong(): number {
    return Number(BigInt.asIntN(64, (BigInt(this.next(32)) << 32n) + BigInt(this.next(32))));
  }
  nextBoolean(): boolean {
    return this.next(1) !== 0;
  }
  nextGaussian(): number {
    if (this.nextNextGaussian !== null) {
      const g = this.nextNextGaussian;
      this.nextNextGaussian = null;
      return g;
    }
    let v1, v2, s;
    do {
      v1 = 2 * this.nextDouble() - 1;
      v2 = 2 * this.nextDouble() - 1;
      s = v1 * v1 + v2 * v2;
    } while (s >= 1 || s === 0);
    const m = Math.sqrt((-2 * Math.log(s)) / s);
    this.nextNextGaussian = v2 * m;
    return v1 * m;
  }
}

// ------------------------------------------------------------------------------- java.io

/** java.io.IOException */
export class IOException extends Exception {}

/** Seconds charged per write that reaches the file system (Android flash, buffered by the OS). */
const FILE_WRITE_COST = 2e-5;

/** java.io.File: a path in the robot's file system (relative paths resolve under /sdcard). */
export class JFile {
  readonly path: string;
  constructor(a: JFile | string, b?: string) {
    const base = a instanceof JFile ? a.path : String(a);
    const p = b === undefined ? base : `${base.replace(/\/+$/, "")}/${b}`;
    this.path = p.startsWith("/") ? p : `/sdcard/${p}`;
  }
  mkdirs(): boolean {
    if (host().files.exists(this.path)) return false;
    host().files.mkdirs(this.path);
    return true;
  }
  mkdir(): boolean {
    const fs = host().files;
    if (fs.exists(this.path) || !fs.isDirectory(parentOf(this.path))) return false;
    fs.mkdirs(this.path);
    return true;
  }
  exists(): boolean {
    return host().files.exists(this.path);
  }
  getPath(): string {
    return this.path;
  }
  getAbsolutePath(): string {
    return this.path;
  }
  getName(): string {
    return this.path.slice(this.path.lastIndexOf("/") + 1);
  }
  getParent(): string {
    return parentOf(this.path);
  }
  toString(): string {
    return this.path;
  }
}

/** java.io.Writer: text sink. Subclasses implement sink(). */
export abstract class JWriter {
  protected closed = false;
  protected abstract sink(text: string): void;
  write(x: string | number, off?: number, len?: number): void {
    if (this.closed) throw new IOException("Stream closed");
    let text = typeof x === "number" ? String.fromCharCode(x & 0xffff) : String(x);
    if (off !== undefined) text = text.substr(off, len);
    this.sink(text);
  }
  append(x: unknown): JWriter {
    this.write(x === null ? "null" : valueText(x));
    return this;
  }
  flush(): void {}
  close(): void {
    if (this.closed) return;
    this.flush();
    this.closed = true;
  }
}

/** java.io.FileWriter: writes straight to the robot file system. */
export class JFileWriter extends JWriter {
  private readonly path: string;
  constructor(f: JFile | string, append = false) {
    super();
    this.path = f instanceof JFile ? f.path : new JFile(f).path;
    const fs = host().files;
    if (!fs.isDirectory(parentOf(this.path))) throw new IOException(`${this.path}: open failed: ENOENT (No such file or directory)`);
    if (fs.isDirectory(this.path)) throw new IOException(`${this.path}: open failed: EISDIR (Is a directory)`);
    fs.write(this.path, "", append);
  }
  protected sink(text: string): void {
    host().charge(FILE_WRITE_COST);
    host().files.write(this.path, text, true);
  }
}

/** java.io.BufferedWriter: collects text and passes it on at flush/close (or every 8 KiB). */
export class JBufferedWriter extends JWriter {
  private buf = "";
  constructor(private readonly out: JWriter) {
    super();
  }
  protected sink(text: string): void {
    this.buf += text;
    if (this.buf.length >= 8192) this.flushBuffer();
  }
  private flushBuffer(): void {
    if (this.buf) this.out.write(this.buf);
    this.buf = "";
  }
  newLine(): void {
    this.write("\n");
  }
  override flush(): void {
    this.flushBuffer();
    this.out.flush();
  }
  override close(): void {
    if (this.closed) return;
    this.flush();
    this.out.close();
    this.closed = true;
  }
}

/** java.io.PrintWriter: println/printf over a Writer, a File or a path. Never throws IOException. */
export class JPrintWriter extends JWriter {
  private readonly out: JWriter;
  private error = false;
  constructor(target: JWriter | JFile | string) {
    super();
    this.out = target instanceof JWriter ? target : new JBufferedWriter(new JFileWriter(target));
  }
  protected sink(text: string): void {
    try {
      this.out.write(text);
    } catch (e) {
      if (e instanceof IOException) this.error = true;
      else throw e;
    }
  }
  print(x: unknown): void {
    this.write(x === null ? "null" : valueText(x));
  }
  println(x: unknown = ""): void {
    this.write((x === null ? "null" : valueText(x)) + "\n");
  }
  printf(fmt: unknown, ...a: unknown[]): JPrintWriter {
    this.write(formatWithLocale(fmt, ...a));
    return this;
  }
  format(fmt: unknown, ...a: unknown[]): JPrintWriter {
    return this.printf(fmt, ...a);
  }
  checkError(): boolean {
    this.flush();
    return this.error;
  }
  override flush(): void {
    this.out.flush();
  }
  override close(): void {
    if (this.closed) return;
    this.out.close();
    this.closed = true;
  }
}
