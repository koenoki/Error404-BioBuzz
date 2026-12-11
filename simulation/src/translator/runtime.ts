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
 * Static type of a value being converted to a string. "Object:double"/"Object:float" mark objects
 * (collections, maps) whose numeric contents are Double/Float, so 9.0 prints as "9.0".
 */
export type JTypeTag = "int" | "long" | "short" | "byte" | "double" | "float" | "char" | "boolean" | "String" | "Object" | "Object:double" | "Object:float";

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
    case "Object:double":
      return objToString(x, "double");
    case "Object:float":
      return objToString(x, "float");
    default:
      return objToString(x);
  }
}

/** Wraps an object so formatting functions print it with its static type's tag (see JTypeTag). */
export function withTag(x: unknown, tag: JTypeTag): unknown {
  if (x === null || x === undefined) return x;
  return { toString: () => str(x, tag) };
}

/** Numeric format of numbers nested inside the object being printed (set by Object:double tags). */
let nestedNum: "double" | "float" | null = null;

export function objToString(x: unknown, num: "double" | "float" | null = nestedNum): string {
  if (x === null || x === undefined) return "null";
  if (typeof x === "number") return num === "double" ? dstr(x) : num === "float" ? fstr(x) : Number.isInteger(x) ? String(x) : dstr(x);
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
  forEach(f: (x: T) => void): void {
    for (const x of [...this.a]) f(x);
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
  fill<T>(a: T[], v: T): void {
    a.fill(v);
  },
  toString(a: unknown[] | null): string {
    return a === null ? "null" : "[" + a.map((x) => objToString(x)).join(", ") + "]";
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
    return { getSimpleName: () => n, getName: () => n };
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
  compare: (a: number, b: number) => (a < b ? -1 : a > b ? 1 : 0),
  sum: (a: number, b: number) => a + b,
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
