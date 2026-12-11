/**
 * Java semantics for translated code. Translated OpModes import this as `__j`.
 *
 * Everything here reproduces a place where Java and JavaScript differ: integer arithmetic,
 * casts, string conversion of doubles, String.format, boxed numbers passed as Object,
 * collections, and exceptions. Nothing here touches the simulator; time-related Java APIs
 * (System.nanoTime, Thread.sleep) live in the simulated SDK.
 */

// ---------------------------------------------------------------------------------------------
// Exceptions
// ---------------------------------------------------------------------------------------------

export class Throwable extends Error {
  constructor(message: string | null = null, cause: unknown = null) {
    super(message ?? "");
    this.name = new.target.name;
    this.javaMessage = message;
    if (cause !== null) (this as any).cause = cause;
  }
  javaMessage: string | null;
  getMessage(): string | null {
    return this.javaMessage;
  }
  getLocalizedMessage(): string | null {
    return this.javaMessage;
  }
  getCause(): unknown {
    return (this as any).cause ?? null;
  }
  printStackTrace(): void {}
  /** Constructor call from translated subclasses: super(message[, cause]). */
  $ctor(message: string | null = null, cause: unknown = null): this {
    this.javaMessage = message;
    this.message = message ?? "";
    if (cause !== null) (this as any).cause = cause;
    return this;
  }
  override toString(): string {
    return this.javaMessage === null ? this.name : `${this.name}: ${this.javaMessage}`;
  }
}
export class Exception extends Throwable {}
export class RuntimeException extends Exception {}
export class InterruptedException extends Exception {}
export class IllegalArgumentException extends RuntimeException {}
export class IllegalStateException extends RuntimeException {}
export class ArithmeticException extends RuntimeException {}
export class NullPointerException extends RuntimeException {}
export class ClassCastException extends RuntimeException {}
export class IndexOutOfBoundsException extends RuntimeException {}
export class ArrayIndexOutOfBoundsException extends IndexOutOfBoundsException {}
export class UnsupportedOperationException extends RuntimeException {}
export class NumberFormatException extends IllegalArgumentException {}
export class Error_ extends Throwable {}

/**
 * Signals the simulator uses to unwind OpMode code (stop, match over, fatal sim errors).
 * Translated `catch` blocks always rethrow these, the way the FTC SDK's force-stop cannot be
 * swallowed by robot code.
 */
export class SimSignal extends Error {
  constructor(message: string) {
    super(message);
    this.name = new.target.name;
  }
}

export function isSimSignal(e: unknown): boolean {
  return e instanceof SimSignal;
}

/** Converts whatever was thrown into a Java Throwable for `catch` matching. */
export function wrapEx(e: unknown): unknown {
  if (e instanceof Throwable) return e;
  if (e instanceof TypeError) return new NullPointerException(e.message);
  if (e instanceof RangeError) return new ArithmeticException(e.message);
  if (e instanceof Error) return new RuntimeException(e.message);
  return e;
}

// ---------------------------------------------------------------------------------------------
// Numbers
// ---------------------------------------------------------------------------------------------

/** Java (int) cast from a floating-point value: truncate toward zero, saturate, NaN -> 0. */
export function d2i(x: number): number {
  if (Number.isNaN(x)) return 0;
  if (x >= 2147483647) return 2147483647;
  if (x <= -2147483648) return -2147483648;
  return Math.trunc(x) | 0;
}

/** Java (long) cast from a floating-point value (longs are JS numbers: exact to 2^53). */
export function d2l(x: number): number {
  if (Number.isNaN(x)) return 0;
  if (x >= 9223372036854775807) return 9223372036854775807;
  if (x <= -9223372036854775808) return -9223372036854775808;
  return Math.trunc(x);
}

/** Java (int) cast from long: keep the low 32 bits. */
export function l2i(x: number): number {
  return Number(BigInt.asIntN(32, BigInt(Math.trunc(x))));
}

export function i2s(x: number): number {
  return (x << 16) >> 16;
}
export function i2b(x: number): number {
  return (x << 24) >> 24;
}
export function i2c(x: number): number {
  return x & 0xffff;
}

/** Integer division with Java semantics. */
export function idiv(a: number, b: number): number {
  if (b === 0) throw new ArithmeticException("/ by zero");
  return Math.trunc(a / b) | 0;
}
export function ldiv(a: number, b: number): number {
  if (b === 0) throw new ArithmeticException("/ by zero");
  return Math.trunc(a / b);
}
export function imod(a: number, b: number): number {
  if (b === 0) throw new ArithmeticException("/ by zero");
  return a % b;
}

/** Math.round(double) -> long: floor(x + 0.5), NaN -> 0. */
export function round(x: number): number {
  if (Number.isNaN(x)) return 0;
  return Math.floor(x + 0.5);
}

export function signum(x: number): number {
  return x > 0 ? 1 : x < 0 ? -1 : x;
}

export function floorDiv(a: number, b: number): number {
  if (b === 0) throw new ArithmeticException("/ by zero");
  return Math.floor(a / b);
}
export function floorMod(a: number, b: number): number {
  if (b === 0) throw new ArithmeticException("/ by zero");
  return a - Math.floor(a / b) * b;
}
export function clamp(v: number, lo: number, hi: number): number {
  return Math.min(Math.max(v, lo), hi);
}

/** Boolean & | ^ (both sides evaluated, as in Java). */
export function band(a: boolean, b: boolean): boolean {
  return a && b;
}
export function bor(a: boolean, b: boolean): boolean {
  return a || b;
}
export function bxor(a: boolean, b: boolean): boolean {
  return a !== b;
}

// ---------------------------------------------------------------------------------------------
// Strings
// ---------------------------------------------------------------------------------------------

/** Java's Double.toString. */
export function dstr(x: number): string {
  if (Number.isNaN(x)) return "NaN";
  if (x === Infinity) return "Infinity";
  if (x === -Infinity) return "-Infinity";
  if (x === 0) return Object.is(x, -0) ? "-0.0" : "0.0";
  const ax = Math.abs(x);
  if (ax >= 1e-3 && ax < 1e7) {
    const s = String(x);
    return s.includes(".") || s.includes("e") ? s : s + ".0";
  }
  // scientific: mantissa with at least one decimal, exponent with 'E'
  const [m, e] = x.toExponential().split("e");
  const mant = m!.includes(".") ? m! : m + ".0";
  return `${mant}E${Number(e)}`;
}

/** Java's Float.toString (approximate: uses the shortest representation of the float). */
export function fstr(x: number): string {
  const f = Math.fround(x);
  if (!Number.isFinite(f) || f === 0) return dstr(f);
  // shortest decimal that rounds to the same float
  for (let p = 1; p <= 9; p++) {
    const s = Number(f.toPrecision(p));
    if (Math.fround(s) === f) return dstr(s);
  }
  return dstr(f);
}

/**
 * Static type of a value being converted to a string. "Object:<fmt>" marks objects (collections,
 * maps) whose numeric contents are Double/Float, so 9.0 prints as "9.0": <fmt> is "double" or
 * "float" for every number inside, or "<key>|<value>" for maps (each part "double", "float" or "").
 */
export type JTypeTag = "int" | "long" | "short" | "byte" | "double" | "float" | "char" | "boolean" | "String" | "Object" | `Object:${string}`;
type NumFmt = "double" | "float" | null;

/** String conversion of a value whose static Java type is `t` (for `+` concatenation). */
export function str(x: unknown, t: JTypeTag = "Object"): string {
  if (x === null || x === undefined) return "null";
  switch (t) {
    case "double":
      return dstr(x as number);
    case "float":
      return fstr(x as number);
    case "char":
      return String.fromCharCode(x as number);
    case "int":
    case "long":
    case "short":
    case "byte":
      return String(x);
    case "boolean":
      return x ? "true" : "false";
    default:
      return t.startsWith("Object:") ? objToString(x, t.slice(7)) : objToString(x);
  }
}

/** Wraps an object so formatting functions print it with its static type's tag (see JTypeTag). */
export function withTag(x: unknown, tag: JTypeTag): unknown {
  if (x === null || x === undefined) return x;
  return { toString: () => str(x, tag) };
}

/** Numeric format of numbers nested inside the object being printed (set by Object:<fmt> tags). */
let nestedNum: string | null = null;

const asFmt = (s: string): NumFmt => (s === "double" || s === "float" ? s : null);
/** Format for map keys / values (and for elements of anything else) under a nested format. */
export function keyFmt(): NumFmt {
  return nestedNum === null ? null : asFmt(nestedNum.includes("|") ? nestedNum.split("|")[0]! : nestedNum);
}
export function valFmt(): NumFmt {
  return nestedNum === null ? null : asFmt(nestedNum.includes("|") ? nestedNum.split("|")[1]! : nestedNum);
}

export function objToString(x: unknown, num: string | null = nestedNum): string {
  if (x === null || x === undefined) return "null";
  if (typeof x === "number") {
    const f = num === null ? null : asFmt(num.includes("|") ? num.split("|")[1]! : num);
    return f === "double" ? dstr(x) : f === "float" ? fstr(x) : Number.isInteger(x) ? String(x) : dstr(x);
  }
  if (num !== nestedNum && typeof x === "object") {
    const saved = nestedNum;
    nestedNum = num;
    try {
      return String(x);
    } finally {
      nestedNum = saved;
    }
  }
  if (typeof x === "boolean") return x ? "true" : "false";
  if (typeof x === "string") return x;
  return String(x);
}

/** A map's "k=v": keys and values printed with their own numeric formats. */
function entryString(k: unknown, v: unknown): string {
  return `${objToString(k, keyFmt())}=${objToString(v, valFmt())}`;
}

/** A boxed double/float/char/long, used when a primitive is passed where Java expects Object. */
export class Boxed {
  constructor(
    readonly value: number,
    readonly type: "double" | "float" | "char" | "int" | "long" | "short" | "byte",
  ) {}
  valueOf(): number {
    return this.value;
  }
  toString(): string {
    return str(this.value, this.type);
  }
  doubleValue(): number {
    return this.value;
  }
  intValue(): number {
    return d2i(this.value);
  }
}

export function box(x: number, type: Boxed["type"]): Boxed {
  return new Boxed(x, type);
}

/** Unwraps a Boxed to its number (identity for anything else). */
export function unbox(x: unknown): unknown {
  return x instanceof Boxed ? x.value : x;
}

/** Java String.format / Telemetry format subset: %[flags][width][.precision](d|f|s|x|X|o|e|c|b|%|n). */
export function format(fmt: string, ...args: unknown[]): string {
  let i = 0;
  return fmt.replace(/%([-#+ 0,(]*)(\d+)?(?:\.(\d+))?([a-zA-Z%])/g, (whole, flags: string, width, prec, conv: string) => {
    if (conv === "%") return "%";
    if (conv === "n") return "\n";
    if (i >= args.length) throw new IllegalArgumentException(`MissingFormatArgumentException: Format specifier '${whole}'`);
    const raw = args[i++];
    const v = unbox(raw);
    let s: string;
    switch (conv) {
      case "d": {
        if (typeof v !== "number" || (raw instanceof Boxed ? raw.type === "double" || raw.type === "float" : !Number.isInteger(v)))
          throw new IllegalArgumentException(`IllegalFormatConversionException: d != ${javaTypeName(raw)}`);
        s = Math.abs(v).toString();
        if (flags.includes(",")) s = s.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
        s = sign(v, flags) + s;
        break;
      }
      case "f": {
        if (typeof v !== "number") throw new IllegalArgumentException(`IllegalFormatConversionException: f != ${javaTypeName(raw)}`);
        if (raw instanceof Boxed ? !(raw.type === "double" || raw.type === "float") : false)
          throw new IllegalArgumentException(`IllegalFormatConversionException: f != java.lang.Integer`);
        const p = prec === undefined ? 6 : Number(prec);
        s = Number.isFinite(v) ? roundHalfUp(Math.abs(v), p) : Number.isNaN(v) ? "NaN" : "Infinity";
        if (flags.includes(",")) {
          const [a, b] = s.split(".");
          s = a!.replace(/\B(?=(\d{3})+(?!\d))/g, ",") + (b !== undefined ? "." + b : "");
        }
        s = sign(v, flags) + s;
        break;
      }
      case "e":
      case "E": {
        const p = prec === undefined ? 6 : Number(prec);
        const t = Number.isFinite(v as number) ? expHalfUp(v as number, p) : Number.isNaN(v as number) ? "NaN" : (v as number) > 0 ? "Infinity" : "-Infinity";
        s = conv === "E" ? t.toUpperCase() : t;
        break;
      }
      case "x":
      case "X":
        s = ((v as number) >>> 0).toString(16);
        if (conv === "X") s = s.toUpperCase();
        break;
      case "o":
        s = ((v as number) >>> 0).toString(8);
        break;
      case "c":
        s = typeof v === "number" ? String.fromCharCode(v) : String(v);
        break;
      case "b":
      case "B":
        s = v === null || v === undefined ? "false" : typeof v === "boolean" ? String(v) : "true";
        break;
      case "s":
      case "S":
        s = raw instanceof Boxed ? raw.toString() : objToString(v);
        if (prec !== undefined) s = s.slice(0, Number(prec));
        if (conv === "S") s = s.toUpperCase();
        break;
      default:
        throw new IllegalArgumentException(`UnknownFormatConversionException: Conversion = '${conv}'`);
    }
    if (width !== undefined && s.length < Number(width)) {
      const w = Number(width);
      if (flags.includes("-")) s = s.padEnd(w);
      else if (flags.includes("0") && /[dfeExX]/.test(conv)) {
        const neg = s.startsWith("-") || s.startsWith("+") ? s[0] : "";
        s = neg + s.slice(neg.length).padStart(w - neg.length, "0");
      } else s = s.padStart(w);
    }
    return s;
  });
}

function sign(v: number, flags: string): string {
  if (v < 0 || Object.is(v, -0)) return "-";
  if (flags.includes("+")) return "+";
  if (flags.includes(" ")) return " ";
  return "";
}

/** Java's Formatter rounds HALF_UP on the exact decimal value of the double. */
/** Shortest round-trip decimal digits of a finite x >= 0: x = 0.DIGITS x 10^pointPos. */
function shortestDigits(x: number): { digits: string; pointPos: number } {
  if (x === 0) return { digits: "0", pointPos: 1 };
  const [m, e] = x.toExponential().split("e");
  return { digits: m!.replace(".", ""), pointPos: Number(e) + 1 };
}

/** Rounds a digit string to `keep` digits, HALF_UP. Returns the kept digits (may carry to one more digit). */
function roundDigits(digits: string, keep: number): string {
  if (keep < 0) return "0";
  const kept = digits.slice(0, keep).padEnd(keep, "0");
  const up = keep < digits.length && digits.charCodeAt(keep) >= 53; /* '5' */
  return (BigInt(kept || "0") + (up ? 1n : 0n)).toString();
}

/**
 * Fixed-point formatting as java.util.Formatter does it for %.Nf: HALF_UP rounding applied to the
 * shortest decimal representation (Double.toString digits), so 1.005 -> "1.01" and 0.125 -> "0.13".
 */
function roundHalfUp(x: number, p: number): string {
  const { digits, pointPos } = shortestDigits(x);
  const s = roundDigits(digits, pointPos + p).padStart(p + 1, "0");
  return p > 0 ? `${s.slice(0, s.length - p)}.${s.slice(s.length - p)}` : s;
}

/** Scientific formatting as Formatter's %.Ne: HALF_UP on the shortest digits, exponent at least 2 digits. */
function expHalfUp(x: number, p: number): string {
  const neg = x < 0 || Object.is(x, -0);
  const { digits, pointPos } = shortestDigits(Math.abs(x));
  let r = roundDigits(digits, p + 1);
  let exp = x === 0 ? 0 : pointPos - 1;
  if (r.length > p + 1) {
    // carried into a new digit (9.99 -> 10.0)
    r = r.slice(0, p + 1);
    exp++;
  }
  r = r.padEnd(p + 1, "0");
  const mant = p > 0 ? `${r[0]}.${r.slice(1)}` : r;
  const es = Math.abs(exp).toString().padStart(2, "0");
  return `${neg ? "-" : ""}${mant}e${exp < 0 ? "-" : "+"}${es}`;
}

function javaTypeName(x: unknown): string {
  if (x instanceof Boxed) return x.type === "double" ? "java.lang.Double" : x.type === "float" ? "java.lang.Float" : "java.lang.Integer";
  if (typeof x === "number") return Number.isInteger(x) ? "java.lang.Integer" : "java.lang.Double";
  if (typeof x === "string") return "java.lang.String";
  if (typeof x === "boolean") return "java.lang.Boolean";
  return "java.lang.Object";
}

/** Methods of java.lang.String, called as __j.S.method(receiver, ...args). */
export const S = {
  equals: (a: string, b: unknown) => a === unbox(b),
  equalsIgnoreCase: (a: string, b: string | null) => b !== null && a.toLowerCase() === b.toLowerCase(),
  length: (a: string) => a.length,
  isEmpty: (a: string) => a.length === 0,
  charAt: (a: string, i: number) => {
    if (i < 0 || i >= a.length) throw new IndexOutOfBoundsException(`index ${i}, length ${a.length}`);
    return a.charCodeAt(i);
  },
  substring: (a: string, b: number, e?: number) => a.substring(b, e),
  indexOf: (a: string, s: string | number, from?: number) => a.indexOf(typeof s === "number" ? String.fromCharCode(s) : s, from),
  lastIndexOf: (a: string, s: string | number) => a.lastIndexOf(typeof s === "number" ? String.fromCharCode(s) : s),
  contains: (a: string, s: string) => a.includes(s),
  startsWith: (a: string, s: string) => a.startsWith(s),
  endsWith: (a: string, s: string) => a.endsWith(s),
  toUpperCase: (a: string) => a.toUpperCase(),
  toLowerCase: (a: string) => a.toLowerCase(),
  trim: (a: string) => a.trim(),
  replace: (a: string, x: string | number, y: string | number) =>
    a.split(typeof x === "number" ? String.fromCharCode(x) : x).join(typeof y === "number" ? String.fromCharCode(y) : y),
  split: (a: string, re: string) => {
    const parts = a.split(new RegExp(re));
    while (parts.length > 1 && parts[parts.length - 1] === "") parts.pop();
    return parts;
  },
  compareTo: (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0),
  hashCode: (a: string) => {
    let h = 0;
    for (let i = 0; i < a.length; i++) h = (Math.imul(31, h) + a.charCodeAt(i)) | 0;
    return h;
  },
  toString: (a: string) => a,
  concat: (a: string, b: string) => a + b,
} as const;

export function parseInt_(s: string, radix = 10): number {
  const t = s.trim() === s ? s : "x";
  if (!/^[+-]?[0-9a-zA-Z]+$/.test(t)) throw new NumberFormatException(`For input string: "${s}"`);
  const v = Number.parseInt(t, radix);
  if (Number.isNaN(v) || v > 2147483647 || v < -2147483648) throw new NumberFormatException(`For input string: "${s}"`);
  return v;
}

export function parseDouble(s: string): number {
  const v = Number(s.trim());
  if (s.trim() === "" || Number.isNaN(v)) {
    if (s.trim() === "NaN") return NaN;
    throw new NumberFormatException(`For input string: "${s}"`);
  }
  return v;
}

/** java.lang.StringBuilder */
export class StringBuilder {
  private s: string;
  constructor(init: string | number = "") {
    this.s = typeof init === "string" ? init : "";
  }
  append(x: unknown): StringBuilder {
    this.s += x instanceof Boxed ? x.toString() : objToString(x);
    return this;
  }
  length(): number {
    return this.s.length;
  }
  setLength(n: number): void {
    this.s = this.s.slice(0, n).padEnd(n, "\0");
  }
  toString(): string {
    return this.s;
  }
}

// ---------------------------------------------------------------------------------------------
// Arrays and collections
// ---------------------------------------------------------------------------------------------

/** new T[n][m]...: zero-initialised multi-dimensional array. */
export function newArray(fill: unknown, ...dims: number[]): any[] {
  const [n, ...rest] = dims;
  if (n! < 0) throw new RuntimeException(`NegativeArraySizeException: ${n}`);
  const a = new Array(n);
  for (let i = 0; i < n!; i++) a[i] = rest.length ? (rest[0] === undefined ? null : newArray(fill, ...rest)) : fill;
  return a;
}

/** Bounds-checked array read (Java throws instead of returning undefined). */
export function aget<T>(a: T[], i: number): T {
  if (a === null || a === undefined) throw new NullPointerException("array is null");
  if (i < 0 || i >= a.length || !Number.isInteger(i)) throw new ArrayIndexOutOfBoundsException(`Index ${i} out of bounds for length ${a.length}`);
  return a[i]!;
}

export function aset<T>(a: T[], i: number, v: T): T {
  if (a === null || a === undefined) throw new NullPointerException("array is null");
  if (i < 0 || i >= a.length || !Number.isInteger(i)) throw new ArrayIndexOutOfBoundsException(`Index ${i} out of bounds for length ${a.length}`);
  a[i] = v;
  return v;
}

export class Iterator_<T> {
  private i = 0;
  constructor(private readonly items: T[]) {}
  hasNext(): boolean {
    return this.i < this.items.length;
  }
  next(): T {
    if (this.i >= this.items.length) throw new RuntimeException("NoSuchElementException");
    return this.items[this.i++]!;
  }
}

/** java.util.List / ArrayList / LinkedList. */
export class ArrayList<T> {
  protected a: T[];
  constructor(init?: number | ArrayList<T> | Iterable<T>) {
    this.a = typeof init === "number" || init === undefined ? [] : [...(init as Iterable<T>)];
  }
  static of<T>(...xs: T[]): ArrayList<T> {
    return new ImmutableList(xs);
  }
  add(a: T | number, b?: T): boolean {
    if (b !== undefined) {
      this.checkMutable();
      const i = a as number;
      if (i < 0 || i > this.a.length) throw new IndexOutOfBoundsException(`Index: ${i}, Size: ${this.a.length}`);
      this.a.splice(i, 0, b);
      return true;
    }
    this.checkMutable();
    this.a.push(a as T);
    return true;
  }
  addAll(xs: Iterable<T>): boolean {
    this.checkMutable();
    for (const x of xs) this.a.push(x);
    return true;
  }
  get(i: number): T {
    if (i < 0 || i >= this.a.length) throw new IndexOutOfBoundsException(`Index ${i} out of bounds for length ${this.a.length}`);
    return this.a[i]!;
  }
  set(i: number, v: T): T {
    if (i < 0 || i >= this.a.length) throw new IndexOutOfBoundsException(`Index ${i} out of bounds for length ${this.a.length}`);
    const old = this.a[i]!;
    this.a[i] = v;
    return old;
  }
  remove(x: number | T): T | boolean {
    this.checkMutable();
    if (typeof x === "number") {
      if (x < 0 || x >= this.a.length) throw new IndexOutOfBoundsException(`Index ${x} out of bounds for length ${this.a.length}`);
      return this.a.splice(x, 1)[0]!;
    }
    const i = this.indexOf(x);
    if (i < 0) return false;
    this.a.splice(i, 1);
    return true;
  }
  size(): number {
    return this.a.length;
  }
  isEmpty(): boolean {
    return this.a.length === 0;
  }
  clear(): void {
    this.checkMutable();
    this.a.length = 0;
  }
  contains(x: T): boolean {
    return this.indexOf(x) >= 0;
  }
  indexOf(x: T): number {
    const u = unbox(x);
    return this.a.findIndex((y) => y === u || (y as any)?.equals?.(x) === true);
  }
  iterator(): Iterator_<T> {
    return new Iterator_(this.a);
  }
  forEach(f: unknown): void {
    const fn = fnOf(f, "accept");
    for (const x of [...this.a]) fn(x);
  }
  equals(o: unknown): boolean {
    if (o === this) return true;
    if (!(o instanceof ArrayList) || o.size() !== this.a.length) return false;
    const b = o.toArray();
    return this.a.every((x, i) => objEquals(x, b[i]));
  }
  hashCode(): number {
    let h = 1;
    for (const x of this.a) h = (Math.imul(31, h) + objHash(x)) | 0;
    return h;
  }
  stream(): never {
    throw new UnsupportedOperationException("streams are not supported in the simulator");
  }
  toArray(): T[] {
    return [...this.a];
  }
  [Symbol.iterator](): IterableIterator<T> {
    return this.a[Symbol.iterator]();
  }
  toString(): string {
    return "[" + this.a.map((x) => objToString(x)).join(", ") + "]";
  }
  protected checkMutable(): void {}
}

class ImmutableList<T> extends ArrayList<T> {
  protected override checkMutable(): void {
    throw new UnsupportedOperationException(null);
  }
}

/** Arrays.asList: fixed size (set allowed, add/remove throw). */
class FixedSizeList<T> extends ArrayList<T> {
  protected override checkMutable(): void {
    throw new UnsupportedOperationException(null);
  }
}

export const Arrays = {
  asList<T>(...xs: T[]): ArrayList<T> {
    return new FixedSizeList(xs);
  },
  /** Copy with the new length: truncated, or padded with the element type's default (pass it for non-numeric arrays). */
  copyOf<T>(a: T[], n: number, fill: unknown = 0): T[] {
    if (n < 0) throw new RuntimeException("NegativeArraySizeException: " + n);
    const out = a.slice(0, n);
    while (out.length < n) out.push((a.length && typeof a[0] !== "number" ? null : fill) as T);
    return out;
  },
  copyOfRange<T>(a: T[], from: number, to: number): T[] {
    if (from < 0 || from > a.length) throw new ArrayIndexOutOfBoundsException(`Index ${from} out of bounds for length ${a.length}`);
    if (from > to) throw new IllegalArgumentException(`${from} > ${to}`);
    const out = a.slice(from, to);
    while (out.length < to - from) out.push((a.length && typeof a[0] !== "number" ? null : 0) as T);
    return out;
  },
  equals(a: unknown[] | null, b: unknown[] | null): boolean {
    if (a === b) return true;
    if (a === null || b === null || a.length !== b.length) return false;
    return a.every((x, i) => objEquals(x, b[i]));
  },
  hashCode(a: unknown[] | null): number {
    if (a === null) return 0;
    let h = 1;
    for (const x of a) h = (Math.imul(31, h) + objHash(x)) | 0;
    return h;
  },
  fill<T>(a: T[], v: T): void {
    a.fill(v);
  },
  /** `num` is the element format of double[]/float[] arrays (passed by the translator). */
  toString(a: unknown[] | null, num: string | null = null): string {
    return a === null ? "null" : "[" + a.map((x) => objToString(x, num)).join(", ") + "]";
  },
  sort(a: number[]): void {
    a.sort((x, y) => x - y);
  },
};

export const Collections = {
  emptyList<T>(): ArrayList<T> {
    return new ImmutableList<T>([]);
  },
  unmodifiableList<T>(l: ArrayList<T>): ArrayList<T> {
    return new ImmutableList<T>(l.toArray());
  },
  singletonList<T>(x: T): ArrayList<T> {
    return new ImmutableList<T>([x]);
  },
};

/** java.util.HashMap / Map (insertion-ordered, like LinkedHashMap). */
export class HashMap<K, V> {
  private m = new Map<unknown, V>();
  put(k: K, v: V): V | null {
    const key = unbox(k);
    const old = this.m.has(key) ? this.m.get(key)! : null;
    this.m.set(key, v);
    return old;
  }
  get(k: K): V | null {
    const key = unbox(k);
    return this.m.has(key) ? this.m.get(key)! : null;
  }
  getOrDefault(k: K, d: V): V {
    const key = unbox(k);
    return this.m.has(key) ? this.m.get(key)! : d;
  }
  containsKey(k: K): boolean {
    return this.m.has(unbox(k));
  }
  remove(k: K): V | null {
    const key = unbox(k);
    const old = this.m.has(key) ? this.m.get(key)! : null;
    this.m.delete(key);
    return old;
  }
  size(): number {
    return this.m.size;
  }
  isEmpty(): boolean {
    return this.m.size === 0;
  }
  clear(): void {
    this.m.clear();
  }
  keySet(): ArrayList<K> {
    return new ArrayList([...this.m.keys()] as K[]);
  }
  values(): ArrayList<V> {
    return new ArrayList([...this.m.values()]);
  }
  entrySet(): ArrayList<MapEntry<K, V>> {
    return new ArrayList([...this.m].map(([k, v]) => new MapEntry(k as K, v)));
  }
  putIfAbsent(k: K, v: V): V | null {
    const old = this.get(k);
    if (old === null) this.put(k, v);
    return old;
  }
  computeIfAbsent(k: K, f: unknown): V | null {
    const old = this.get(k);
    if (old !== null) return old;
    const v = fnOf(f, "apply")(k) as V | null;
    if (v !== null && v !== undefined) this.put(k, v);
    return v ?? null;
  }
  forEach(f: unknown): void {
    const fn = fnOf(f, "accept");
    for (const [k, v] of [...this.m]) fn(k, v);
  }
  toString(): string {
    return "{" + [...this.m].map(([k, v]) => entryString(k, v)).join(", ") + "}";
  }
}

/** java.util.Map.Entry (an immutable snapshot, like TreeMap's entries). */
export class MapEntry<K, V> {
  constructor(
    private readonly k: K,
    private readonly v: V,
  ) {}
  getKey(): K {
    return this.k;
  }
  getValue(): V {
    return this.v;
  }
  equals(o: unknown): boolean {
    return o instanceof MapEntry && objEquals(this.k, o.k) && objEquals(this.v, o.v);
  }
  hashCode(): number {
    return objHash(this.k) ^ objHash(this.v);
  }
  toString(): string {
    return entryString(this.k, this.v);
  }
}

/**
 * java.util.TreeMap / NavigableMap: keys kept sorted (natural order or a Comparator). A sorted
 * array with binary search: the maps autonomous code builds are small.
 */
export class TreeMap<K, V> {
  private ks: K[] = [];
  private vs: V[] = [];
  private cmp: (a: K, b: K) => number = naturalCompare;
  constructor(c?: unknown) {
    this.$ctor(c);
  }
  /** Constructor call from translated subclasses: super() or super(comparator). */
  $ctor(c?: unknown): this {
    if (c !== undefined && c !== null) this.cmp = fnOf(c, "compare") as (a: K, b: K) => number;
    return this;
  }
  /** Index of the first key >= k (and whether it is equal). */
  private find(k: K): [number, boolean] {
    if (k === null || k === undefined) throw new NullPointerException("TreeMap key is null");
    let lo = 0;
    let hi = this.ks.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.cmp(this.ks[mid]!, k) < 0) lo = mid + 1;
      else hi = mid;
    }
    return [lo, lo < this.ks.length && this.cmp(this.ks[lo]!, k) === 0];
  }
  private entry(i: number): MapEntry<K, V> | null {
    return i >= 0 && i < this.ks.length ? new MapEntry(this.ks[i]!, this.vs[i]!) : null;
  }
  private key(i: number): K | null {
    return i >= 0 && i < this.ks.length ? this.ks[i]! : null;
  }
  put(k: K, v: V): V | null {
    const key = unbox(k) as K;
    const [i, hit] = this.find(key);
    if (hit) {
      const old = this.vs[i]!;
      this.vs[i] = v;
      return old;
    }
    this.ks.splice(i, 0, key);
    this.vs.splice(i, 0, v);
    return null;
  }
  get(k: K): V | null {
    const [i, hit] = this.find(unbox(k) as K);
    return hit ? this.vs[i]! : null;
  }
  getOrDefault(k: K, d: V): V {
    const [i, hit] = this.find(unbox(k) as K);
    return hit ? this.vs[i]! : d;
  }
  containsKey(k: K): boolean {
    return this.find(unbox(k) as K)[1];
  }
  remove(k: K): V | null {
    const [i, hit] = this.find(unbox(k) as K);
    if (!hit) return null;
    const old = this.vs[i]!;
    this.ks.splice(i, 1);
    this.vs.splice(i, 1);
    return old;
  }
  size(): number {
    return this.ks.length;
  }
  isEmpty(): boolean {
    return this.ks.length === 0;
  }
  clear(): void {
    this.ks = [];
    this.vs = [];
  }
  keySet(): ArrayList<K> {
    return new ArrayList([...this.ks]);
  }
  values(): ArrayList<V> {
    return new ArrayList([...this.vs]);
  }
  entrySet(): ArrayList<MapEntry<K, V>> {
    return new ArrayList(this.ks.map((k, i) => new MapEntry(k, this.vs[i]!)));
  }
  firstKey(): K {
    if (!this.ks.length) throw new RuntimeException("NoSuchElementException");
    return this.ks[0]!;
  }
  lastKey(): K {
    if (!this.ks.length) throw new RuntimeException("NoSuchElementException");
    return this.ks[this.ks.length - 1]!;
  }
  firstEntry(): MapEntry<K, V> | null {
    return this.entry(0);
  }
  lastEntry(): MapEntry<K, V> | null {
    return this.entry(this.ks.length - 1);
  }
  /** Greatest key <= k. */
  floorEntry(k: K): MapEntry<K, V> | null {
    const [i, hit] = this.find(unbox(k) as K);
    return this.entry(hit ? i : i - 1);
  }
  floorKey(k: K): K | null {
    const [i, hit] = this.find(unbox(k) as K);
    return this.key(hit ? i : i - 1);
  }
  /** Least key >= k. */
  ceilingEntry(k: K): MapEntry<K, V> | null {
    return this.entry(this.find(unbox(k) as K)[0]);
  }
  ceilingKey(k: K): K | null {
    return this.key(this.find(unbox(k) as K)[0]);
  }
  /** Greatest key < k. */
  lowerEntry(k: K): MapEntry<K, V> | null {
    return this.entry(this.find(unbox(k) as K)[0] - 1);
  }
  lowerKey(k: K): K | null {
    return this.key(this.find(unbox(k) as K)[0] - 1);
  }
  /** Least key > k. */
  higherEntry(k: K): MapEntry<K, V> | null {
    const [i, hit] = this.find(unbox(k) as K);
    return this.entry(hit ? i + 1 : i);
  }
  higherKey(k: K): K | null {
    const [i, hit] = this.find(unbox(k) as K);
    return this.key(hit ? i + 1 : i);
  }
  forEach(f: unknown): void {
    const fn = fnOf(f, "accept");
    for (let i = 0; i < this.ks.length; i++) fn(this.ks[i], this.vs[i]);
  }
  toString(): string {
    return "{" + this.ks.map((k, i) => entryString(k, this.vs[i])).join(", ") + "}";
  }
}

/** java.util.ArrayDeque / Deque / Queue. */
export class ArrayDeque<T> {
  private a: T[];
  constructor(init?: number | Iterable<T>) {
    this.a = typeof init === "number" || init === undefined ? [] : [...init];
  }
  private nonNull(x: T): T {
    if (x === null || x === undefined) throw new NullPointerException("ArrayDeque does not permit null elements");
    return x;
  }
  private first(): T {
    if (!this.a.length) throw new RuntimeException("NoSuchElementException");
    return this.a[0]!;
  }
  private last(): T {
    if (!this.a.length) throw new RuntimeException("NoSuchElementException");
    return this.a[this.a.length - 1]!;
  }
  add(x: T): boolean {
    this.a.push(this.nonNull(x));
    return true;
  }
  addAll(xs: Iterable<T>): boolean {
    for (const x of xs) this.add(x);
    return true;
  }
  addFirst(x: T): void {
    this.a.unshift(this.nonNull(x));
  }
  addLast(x: T): void {
    this.a.push(this.nonNull(x));
  }
  offer(x: T): boolean {
    return this.add(x);
  }
  offerFirst(x: T): boolean {
    this.addFirst(x);
    return true;
  }
  offerLast(x: T): boolean {
    return this.add(x);
  }
  push(x: T): void {
    this.addFirst(x);
  }
  pop(): T {
    return this.removeFirst();
  }
  /** remove() takes the head; remove(o) removes the first occurrence of o. */
  remove(...o: unknown[]): T | boolean {
    if (o.length === 0) return this.removeFirst();
    const i = this.a.findIndex((y) => objEquals(o[0], y));
    if (i < 0) return false;
    this.a.splice(i, 1);
    return true;
  }
  removeFirst(): T {
    const x = this.first();
    this.a.shift();
    return x;
  }
  removeLast(): T {
    const x = this.last();
    this.a.pop();
    return x;
  }
  poll(): T | null {
    return this.a.length ? this.a.shift()! : null;
  }
  pollFirst(): T | null {
    return this.poll();
  }
  pollLast(): T | null {
    return this.a.length ? this.a.pop()! : null;
  }
  peek(): T | null {
    return this.a.length ? this.a[0]! : null;
  }
  peekFirst(): T | null {
    return this.peek();
  }
  peekLast(): T | null {
    return this.a.length ? this.a[this.a.length - 1]! : null;
  }
  element(): T {
    return this.first();
  }
  getFirst(): T {
    return this.first();
  }
  getLast(): T {
    return this.last();
  }
  size(): number {
    return this.a.length;
  }
  isEmpty(): boolean {
    return this.a.length === 0;
  }
  clear(): void {
    this.a.length = 0;
  }
  contains(x: unknown): boolean {
    return this.a.some((y) => objEquals(x, y));
  }
  iterator(): Iterator_<T> {
    return new Iterator_([...this.a]);
  }
  forEach(f: unknown): void {
    const fn = fnOf(f, "accept");
    for (const x of [...this.a]) fn(x);
  }
  [Symbol.iterator](): IterableIterator<T> {
    return [...this.a][Symbol.iterator]();
  }
  toString(): string {
    return "[" + this.a.map((x) => objToString(x)).join(", ") + "]";
  }
}

/** java.util.Objects. */
export const Objects = {
  equals: (a: unknown, b: unknown) => objEquals(a, b),
  hashCode: (a: unknown) => (a === null || a === undefined ? 0 : objHash(a)),
  hash: (...xs: unknown[]) => Arrays.hashCode(xs),
  isNull: (a: unknown) => a === null || a === undefined,
  nonNull: (a: unknown) => a !== null && a !== undefined,
  toString: (a: unknown, d?: string) => (a === null || a === undefined ? (d ?? "null") : objToString(a)),
  requireNonNull<T>(a: T, msg?: string): T {
    if (a === null || a === undefined) throw new NullPointerException(msg ?? null);
    return a;
  },
  requireNonNullElse<T>(a: T, d: T): T {
    return a === null || a === undefined ? Objects.requireNonNull(d, "defaultObj") : a;
  },
};

/** java.util.OptionalDouble. */
export class OptionalDouble {
  private static readonly EMPTY = new OptionalDouble(false, 0);
  private constructor(
    private readonly present: boolean,
    private readonly value: number,
  ) {}
  static empty(): OptionalDouble {
    return OptionalDouble.EMPTY;
  }
  static of(v: number): OptionalDouble {
    return new OptionalDouble(true, v);
  }
  isPresent(): boolean {
    return this.present;
  }
  isEmpty(): boolean {
    return !this.present;
  }
  getAsDouble(): number {
    if (!this.present) throw new RuntimeException("NoSuchElementException: No value present");
    return this.value;
  }
  orElse(d: number): number {
    return this.present ? this.value : d;
  }
  toString(): string {
    return this.present ? `OptionalDouble[${dstr(this.value)}]` : "OptionalDouble.empty";
  }
}


// ---------------------------------------------------------------------------------------------
// Casts and objects
// ---------------------------------------------------------------------------------------------

/** Checked reference cast. `cls` is a runtime class, or null for types without one (interfaces). */
export function cast<T>(x: T, cls: unknown, javaName: string): T {
  if (x === null || x === undefined || cls === null) return x;
  if (typeof cls === "function" && !(x instanceof (cls as any))) {
    const actual = (x as any)?.constructor?.name ?? typeof x;
    throw new ClassCastException(`class ${actual} cannot be cast to class ${javaName}`);
  }
  return x;
}

/** Null check for a member access (Java throws NullPointerException). */
export function nn<T>(x: T, what: string): NonNullable<T> {
  if (x === null || x === undefined) throw new NullPointerException(`Cannot invoke "${what}" because value is null`);
  return x as NonNullable<T>;
}

/** Object.equals for values whose class is unknown statically. */
export function eq(a: unknown, b: unknown): boolean {
  if (a === null || a === undefined) throw new NullPointerException("equals on null");
  if (typeof (a as any).equals === "function") return (a as any).equals(b);
  return unbox(a) === unbox(b);
}

/** Base for translated Java enums. */
export class JEnum {
  constructor(
    private readonly _name: string,
    private readonly _ordinal: number,
  ) {}
  name(): string {
    return this._name;
  }
  ordinal(): number {
    return this._ordinal;
  }
  toString(): string {
    return this._name;
  }
  equals(o: unknown): boolean {
    return this === o;
  }
  compareTo(o: JEnum): number {
    return this._ordinal - o._ordinal;
  }
}

/** Base for translated Java classes that don't extend an SDK class. */
export class JObject {
  $ctor(): this {
    return this;
  }
  equals(o: unknown): boolean {
    return this === o;
  }
  hashCode(): number {
    return 0;
  }
  toString(): string {
    return `${this.constructor.name}@0`;
  }
  getClass(): { getSimpleName(): string; getName(): string } {
    const n = this.constructor.name;
    // anonymous classes have an empty simple name in Java
    const simple = Object.hasOwn(this.constructor, "__anon") ? "" : n;
    return { getSimpleName: () => simple, getName: () => n };
  }
}

/** Bounds-checked array index: `a[ci(a, i)]` reads and writes like Java (throws when out of range). */
export function ci(a: unknown[], i: number): number {
  if (a === null || a === undefined) throw new NullPointerException("array is null");
  if (i < 0 || i >= a.length) throw new ArrayIndexOutOfBoundsException(`Index ${i} out of bounds for length ${a.length}`);
  return i;
}

/** instanceof against a user interface (interfaces have no runtime class in TypeScript). */
export function impl(x: unknown, ifaceKey: string): boolean {
  if (x === null || x === undefined) return false;
  for (let c = (x as any).constructor; c && c !== Object; c = Object.getPrototypeOf(c)) {
    if (Array.isArray(c.__ifaces) && c.__ifaces.includes(ifaceKey)) return true;
  }
  return false;
}

/**
 * A lambda or method reference converted to a functional interface: an object whose prototype is
 * the interface's class (so its default methods work) with the abstract method bound to `fn`.
 * `iface` is null for JDK/SDK interfaces (Runnable, Supplier...).
 */
/**
 * The function behind a functional-interface value: a lambda (plain function or `lam` object) or an
 * object of a class implementing the interface (its `method` is called).
 */
export function fnOf(f: unknown, method: string): (...a: any[]) => unknown {
  if (typeof f === "function") return f as (...a: any[]) => unknown;
  if (f === null || f === undefined) throw new NullPointerException("functional interface value is null");
  const o = f as any;
  if (typeof o.$fn === "function") return o.$fn;
  if (typeof o[method] === "function") return (...a: any[]) => o[method](...a);
  throw new ClassCastException(`${o?.constructor?.name ?? typeof o} is not a functional interface value (${method})`);
}

/** Natural ordering (Comparable): numbers, strings, booleans, enums and objects with compareTo. */
export function naturalCompare(a: unknown, b: unknown): number {
  const x = unbox(a);
  const y = unbox(b);
  if (typeof x === "number" && typeof y === "number") return JDouble.compare(x, y);
  if (typeof x === "string" && typeof y === "string") return x < y ? -1 : x > y ? 1 : 0;
  if (typeof x === "boolean" && typeof y === "boolean") return x === y ? 0 : x ? 1 : -1;
  if (x !== null && typeof (x as any).compareTo === "function") return (x as any).compareTo(b);
  throw new ClassCastException(`${(x as any)?.constructor?.name ?? typeof x} cannot be cast to class java.lang.Comparable`);
}

/** equals() for any Java value (null-safe, boxed numbers by value). */
export function objEquals(a: unknown, b: unknown): boolean {
  if (a === null || a === undefined) return b === null || b === undefined;
  const x = unbox(a);
  if (typeof x === "object" && typeof (x as any).equals === "function") return (x as any).equals(b);
  const y = unbox(b);
  if (typeof x === "number" && typeof y === "number") return x === y || (Number.isNaN(x) && Number.isNaN(y));
  return x === y;
}

/** hashCode() for any Java value. Doubles hash like Double.hashCode (bits of the IEEE value). */
export function objHash(a: unknown): number {
  if (a === null || a === undefined) return 0;
  const x = unbox(a);
  if (typeof x === "string") return S.hashCode(x);
  if (typeof x === "boolean") return x ? 1231 : 1237;
  if (typeof x === "number") {
    if (Number.isInteger(x) && x >= -2147483648 && x <= 2147483647 && !(a instanceof Boxed && (a.type === "double" || a.type === "float"))) return x | 0;
    const dv = new DataView(new ArrayBuffer(8));
    dv.setFloat64(0, x === 0 ? x : Number.isNaN(x) ? NaN : x);
    return (dv.getInt32(0) ^ dv.getInt32(4)) | 0;
  }
  if (typeof (x as any).hashCode === "function") return (x as any).hashCode() | 0;
  return 0;
}

/**
 * A call whose receiver's static type the translator lost (raw or generic code) to a method name
 * that is overloaded somewhere in the project: overloads are emitted as name$type$type..., so the
 * one taking this many arguments is found at run time (it must be unique).
 */
export function dcall(x: unknown, name: string, a: unknown[]): unknown {
  if (x === null || x === undefined) throw new NullPointerException(`Cannot invoke "${name}()" because value is null`);
  const o = x as any;
  if (typeof o[name] === "function") return o[name](...a);
  if (typeof x !== "object") return vcall(x, name, a);
  const found = new Set<string>();
  for (let p = o; p && p !== Object.prototype; p = Object.getPrototypeOf(p)) {
    for (const k of Object.getOwnPropertyNames(p)) {
      if (!k.startsWith(name + "$") || typeof o[k] !== "function") continue;
      const rest = k.slice(name.length + 1);
      const n = rest === "0" ? 0 : rest.split("$").length;
      if (n === a.length) found.add(k);
    }
  }
  if (found.size !== 1) throw new UnsupportedOperationException(`cannot choose the overload of ${name}() with ${a.length} argument(s) at run time (${found.size} candidates); give the receiver a declared type`);
  return o[[...found][0]!](...a);
}

/** A method called through a method reference: works for strings, boxed numbers and booleans too. */
export function vcall(x: unknown, name: string, a: unknown[]): unknown {
  if (x === null || x === undefined) throw new NullPointerException(`Cannot invoke "${name}()" because value is null`);
  const v = unbox(x);
  if (typeof v === "string") {
    const f = (S as Record<string, (...z: any[]) => unknown>)[name];
    if (!f) throw new UnsupportedOperationException(`String.${name} is not supported`);
    return f(v, ...a);
  }
  if (typeof v === "number" || typeof v === "boolean") {
    switch (name) {
      case "compareTo":
        return naturalCompare(v, a[0]);
      case "equals":
        return objEquals(x, a[0]);
      case "hashCode":
        return objHash(x);
      case "toString":
        return objToString(x);
      case "doubleValue":
      case "floatValue":
      case "booleanValue":
        return v;
      case "intValue":
        return d2i(v as number);
      case "longValue":
        return d2l(v as number);
      case "isNaN":
        return Number.isNaN(v);
    }
    throw new UnsupportedOperationException(`${typeof v}.${name} is not supported`);
  }
  return (x as any)[name](...a);
}

export function lam(iface: (new () => unknown) | null, method: string, fn: (...a: any[]) => unknown): any {
  const o = Object.create(iface ? iface.prototype : JObject.prototype);
  o[method] = fn;
  o.$fn = fn;
  return o;
}

/** Copies interface default methods onto a class that does not define them (more specific interfaces first). */
export function mixDefaults(cls: { prototype: any }, ifaces: { prototype: any }[]): void {
  for (const i of ifaces) {
    for (const name of Object.getOwnPropertyNames(i.prototype)) {
      if (name === "constructor" || name in cls.prototype) continue;
      Object.defineProperty(cls.prototype, name, { value: i.prototype[name], writable: true, configurable: true });
    }
  }
}

const pendingMixins: (() => void)[] = [];

/**
 * mixDefaults once both classes exist: with import cycles between generated modules, an interface
 * may still be uninitialized when an implementing class's module runs. Retried by flushMixins.
 */
export function mixDefaultsWhenReady(cls: () => { prototype: any }, ifaces: () => { prototype: any }[]): void {
  const run = () => mixDefaults(cls(), ifaces());
  try {
    run();
  } catch (e) {
    if (!(e instanceof ReferenceError)) throw e;
    pendingMixins.push(run);
  }
}

/** Retries deferred mixins (called at the end of every generated module). */
export function flushMixins(): void {
  for (let i = 0; i < pendingMixins.length; ) {
    try {
      pendingMixins[i]!();
      pendingMixins.splice(i, 1);
    } catch (e) {
      if (!(e instanceof ReferenceError)) throw e;
      i++;
    }
  }
}

/** After all modules loaded: every deferred mixin must have run. */
export function checkMixins(): void {
  flushMixins();
  if (pendingMixins.length) throw new Error(`internal error: ${pendingMixins.length} interface default-method mixin(s) never ran`);
}

/** An anonymous class with the default methods of the interfaces it implements. */
export function withDefaults<C extends { prototype: any }>(cls: C, ifaces: { prototype: any }[]): C {
  mixDefaults(cls, ifaces);
  return cls;
}

/** Enclosing instance for the next inner-class construction (read by its `$outer` field initializer). */
let pendingOuter: unknown = null;
export function setOuter(o: unknown): void {
  if (o === null || o === undefined) throw new NullPointerException("enclosing instance is null");
  pendingOuter = o;
}
export function peekOuter(): unknown {
  return pendingOuter;
}

// ---------------------------------------------------------------------------------------------
// java.lang statics
// ---------------------------------------------------------------------------------------------

/** Source of randomness for Math.random(); the simulator installs a seeded generator. */
let randomSource: () => number = () => {
  throw new IllegalStateException("Math.random() used before the simulator installed a seeded generator");
};
export function setRandomSource(f: () => number): void {
  randomSource = f;
}

export const JMath = {
  abs: Math.abs,
  max: Math.max,
  min: Math.min,
  sqrt: Math.sqrt,
  cbrt: Math.cbrt,
  pow: Math.pow,
  exp: Math.exp,
  log: Math.log,
  log10: Math.log10,
  sin: Math.sin,
  cos: Math.cos,
  tan: Math.tan,
  asin: Math.asin,
  acos: Math.acos,
  atan: Math.atan,
  atan2: Math.atan2,
  sinh: Math.sinh,
  cosh: Math.cosh,
  tanh: Math.tanh,
  hypot: (a: number, b: number) => Math.hypot(a, b),
  toRadians: (d: number) => (d / 180) * Math.PI,
  toDegrees: (r: number) => (r * 180) / Math.PI,
  round,
  floor: Math.floor,
  ceil: Math.ceil,
  rint: (x: number) => {
    const f = Math.floor(x);
    const d = x - f;
    if (d > 0.5) return f + 1;
    if (d < 0.5) return f;
    return f % 2 === 0 ? f : f + 1;
  },
  signum,
  random: () => randomSource(),
  floorDiv,
  floorMod,
  copySign: (m: number, s: number) => (Object.is(s, -0) || s < 0 ? -Math.abs(m) : Math.abs(m)),
  ulp: (x: number) => {
    const b = new Float64Array([Math.abs(x)]);
    const u = new BigInt64Array(b.buffer);
    u[0]! += 1n;
    return b[0]! - Math.abs(x);
  },
  clamp,
  PI: Math.PI,
  E: Math.E,
};

export const JString = {
  format(fmtOrLocale: unknown, ...args: unknown[]): string {
    return formatWithLocale(fmtOrLocale, ...args);
  },
  valueOf(x: unknown): string {
    return x instanceof Boxed ? x.toString() : objToString(x);
  },
  join(sep: string, ...parts: unknown[]): string {
    const items = parts.length === 1 && parts[0] instanceof ArrayList ? (parts[0] as ArrayList<unknown>).toArray() : parts;
    return items.map((x) => objToString(x)).join(sep);
  },
};

export const JInteger = {
  parseInt: parseInt_,
  valueOf: (x: string | number) => (typeof x === "string" ? parseInt_(x) : x),
  toString: (x: number) => String(x),
  max: Math.max,
  min: Math.min,
  abs: Math.abs,
  signum: (x: number) => Math.sign(x),
  compare: (a: number, b: number) => (a < b ? -1 : a > b ? 1 : 0),
  sum: (a: number, b: number) => (a + b) | 0,
  toHexString: (x: number) => (x >>> 0).toString(16),
  toBinaryString: (x: number) => (x >>> 0).toString(2),
  MAX_VALUE: 2147483647,
  MIN_VALUE: -2147483648,
};

export const JLong = {
  parseLong: (s: string) => {
    const v = Number(s.trim());
    if (!/^[+-]?\d+$/.test(s.trim())) throw new NumberFormatException(`For input string: "${s}"`);
    return v;
  },
  valueOf: (x: string | number) => (typeof x === "string" ? Number(x) : x),
  toString: (x: number) => String(x),
  max: Math.max,
  min: Math.min,
  compare: (a: number, b: number) => (a < b ? -1 : a > b ? 1 : 0),
  MAX_VALUE: 9223372036854775807,
  MIN_VALUE: -9223372036854775808,
};

export const JDouble = {
  parseDouble,
  valueOf: (x: string | number) => (typeof x === "string" ? parseDouble(x) : x),
  toString: dstr,
  isNaN: Number.isNaN,
  isInfinite: (x: number) => x === Infinity || x === -Infinity,
  isFinite: Number.isFinite,
  max: Math.max,
  min: Math.min,
  compare: (a: number, b: number) => {
    if (a < b) return -1;
    if (a > b) return 1;
    const an = Number.isNaN(a);
    const bn = Number.isNaN(b);
    if (an || bn) return an === bn ? 0 : an ? 1 : -1;
    if (a === 0 && b === 0) return Object.is(a, b) ? 0 : Object.is(a, -0) ? -1 : 1;
    return 0;
  },
  sum: (a: number, b: number) => a + b,
  hashCode: (a: number) => objHash(box(a, "double")),
  MAX_VALUE: Number.MAX_VALUE,
  MIN_VALUE: Number.MIN_VALUE,
  POSITIVE_INFINITY: Infinity,
  NEGATIVE_INFINITY: -Infinity,
  NaN: NaN,
};

export const JFloat = {
  parseFloat: (s: string) => Math.fround(parseDouble(s)),
  valueOf: (x: string | number) => (typeof x === "string" ? Math.fround(parseDouble(x)) : x),
  toString: fstr,
  isNaN: Number.isNaN,
  MAX_VALUE: 3.4028234663852886e38,
  MIN_VALUE: 1.401298464324817e-45,
};

export const JBoolean = {
  parseBoolean: (s: string | null) => s !== null && s.toLowerCase() === "true",
  valueOf: (x: string | boolean) => (typeof x === "string" ? x.toLowerCase() === "true" : x),
  toString: (b: boolean) => (b ? "true" : "false"),
  TRUE: true,
  FALSE: false,
};

export const JCharacter = {
  isDigit: (c: number) => c >= 48 && c <= 57,
  isLetter: (c: number) => /\p{L}/u.test(String.fromCharCode(c)),
  isWhitespace: (c: number) => /\s/.test(String.fromCharCode(c)),
  toUpperCase: (c: number) => String.fromCharCode(c).toUpperCase().charCodeAt(0),
  toLowerCase: (c: number) => String.fromCharCode(c).toLowerCase().charCodeAt(0),
};

/** A java.util.Locale value. Formatting is always Locale.US-like (the robot's default too). */
export class LocaleValue {
  constructor(readonly tag: string) {}
  toString(): string {
    return this.tag;
  }
}

const LOCALE_US = new LocaleValue("en_US");
/** format(fmt, args...) or format(Locale, fmt, args...), as String.format and printf accept. */
export function formatWithLocale(fmtOrLocale: unknown, ...args: unknown[]): string {
  if (fmtOrLocale instanceof LocaleValue || fmtOrLocale === null) return format(args[0] as string, ...args.slice(1));
  return format(fmtOrLocale as string, ...args);
}

export const JLocale = { US: LOCALE_US, ENGLISH: new LocaleValue("en"), ROOT: new LocaleValue(""), getDefault: () => LOCALE_US };

/** Placeholders so the manifest's interface entries have an export (never instantiated). */
export const JFunctional = {};
export const JClass = {};
export const JNumber = {};
export const JCharSequence = {};
export const JComparable = {};
export const JRunnable = {};
export const JIterable = {};

const NANOS: Record<string, number> = { NANOSECONDS: 1, MICROSECONDS: 1e3, MILLISECONDS: 1e6, SECONDS: 1e9, MINUTES: 6e10, HOURS: 3.6e12, DAYS: 8.64e13 };

/** java.util.concurrent.TimeUnit: conversions truncate toward zero, like the JDK (long arithmetic). */
export class TimeUnit extends JEnum {
  static readonly NANOSECONDS = new TimeUnit("NANOSECONDS", 0);
  static readonly MICROSECONDS = new TimeUnit("MICROSECONDS", 1);
  static readonly MILLISECONDS = new TimeUnit("MILLISECONDS", 2);
  static readonly SECONDS = new TimeUnit("SECONDS", 3);
  static readonly MINUTES = new TimeUnit("MINUTES", 4);
  static readonly HOURS = new TimeUnit("HOURS", 5);
  static readonly DAYS = new TimeUnit("DAYS", 6);
  static values(): TimeUnit[] {
    return [TimeUnit.NANOSECONDS, TimeUnit.MICROSECONDS, TimeUnit.MILLISECONDS, TimeUnit.SECONDS, TimeUnit.MINUTES, TimeUnit.HOURS, TimeUnit.DAYS];
  }
  static valueOf(n: string): TimeUnit {
    const v = TimeUnit.values().find((e) => e.name() === n);
    if (!v) throw new IllegalArgumentException("No enum constant " + n);
    return v;
  }
  private get ns(): number {
    return NANOS[this.name()]!;
  }
  /** Converts `d` in `unit` to this unit. */
  convert(d: number, unit: TimeUnit): number {
    return d2l((d * unit.ns) / this.ns);
  }
  toNanos(d: number): number {
    return TimeUnit.NANOSECONDS.convert(d, this);
  }
  toMicros(d: number): number {
    return TimeUnit.MICROSECONDS.convert(d, this);
  }
  toMillis(d: number): number {
    return TimeUnit.MILLISECONDS.convert(d, this);
  }
  toSeconds(d: number): number {
    return TimeUnit.SECONDS.convert(d, this);
  }
  toMinutes(d: number): number {
    return TimeUnit.MINUTES.convert(d, this);
  }
}
