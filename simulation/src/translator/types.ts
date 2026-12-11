/** Static Java types as the translator tracks them. */

export type PrimName = "int" | "long" | "short" | "byte" | "char" | "float" | "double" | "boolean";

export type JType =
  | { k: "prim"; n: PrimName }
  /** A class/interface/enum. `key` is an API manifest key ("DcMotor.RunMode") or "u:" + user class key. */
  | { k: "ref"; key: string; args: JType[] }
  | { k: "array"; e: JType }
  | { k: "tvar"; n: string }
  /** The type itself used as an expression (receiver of a static access). */
  | { k: "type"; key: string }
  /** A class literal `X.class`. */
  | { k: "classlit"; of: JType }
  | { k: "void" }
  | { k: "null" }
  | { k: "unknown" };

export const T = {
  int: { k: "prim", n: "int" } as JType,
  long: { k: "prim", n: "long" } as JType,
  double: { k: "prim", n: "double" } as JType,
  float: { k: "prim", n: "float" } as JType,
  char: { k: "prim", n: "char" } as JType,
  boolean: { k: "prim", n: "boolean" } as JType,
  short: { k: "prim", n: "short" } as JType,
  byte: { k: "prim", n: "byte" } as JType,
  void: { k: "void" } as JType,
  null: { k: "null" } as JType,
  unknown: { k: "unknown" } as JType,
  string: { k: "ref", key: "String", args: [] } as JType,
  object: { k: "ref", key: "Object", args: [] } as JType,
};

export function prim(t: JType): PrimName | null {
  if (t.k === "prim") return t.n;
  // unboxing of wrapper types
  if (t.k === "ref") {
    switch (t.key) {
      case "Integer":
        return "int";
      case "Long":
        return "long";
      case "Double":
        return "double";
      case "Float":
        return "float";
      case "Boolean":
        return "boolean";
      case "Character":
        return "char";
    }
  }
  return null;
}

export function isNumeric(t: JType): boolean {
  const p = prim(t);
  return p !== null && p !== "boolean";
}

export function isIntegral(t: JType): boolean {
  const p = prim(t);
  return p === "int" || p === "long" || p === "short" || p === "byte" || p === "char";
}

export function isString(t: JType): boolean {
  return t.k === "ref" && t.key === "String";
}

export function isBoolean(t: JType): boolean {
  return prim(t) === "boolean";
}

const RANK: Record<string, number> = { byte: 1, short: 2, char: 2, int: 3, long: 4, float: 5, double: 6 };

/** Binary numeric promotion. */
export function promote(a: JType, b: JType): JType {
  const pa = prim(a);
  const pb = prim(b);
  if (pa === null || pb === null || pa === "boolean" || pb === "boolean") return T.unknown;
  if (pa === "double" || pb === "double") return T.double;
  if (pa === "float" || pb === "float") return T.float;
  if (pa === "long" || pb === "long") return T.long;
  return T.int;
}

/** Unary numeric promotion. */
export function promote1(a: JType): JType {
  const p = prim(a);
  if (p === "byte" || p === "short" || p === "char") return T.int;
  return p ? { k: "prim", n: p } : T.unknown;
}

/** Is assigning a value of type `from` to `to` a narrowing primitive conversion (compile error without a cast)? */
export function isLossy(from: JType, to: JType): boolean {
  const pf = prim(from);
  const pt = prim(to);
  if (!pf || !pt || pf === "boolean" || pt === "boolean") return false;
  if (pf === pt) return false;
  if (pt === "char") return pf !== "char";
  if (pf === "char") return RANK[pt]! < 3;
  return RANK[pf]! > RANK[pt]!;
}

export function typeToString(t: JType): string {
  switch (t.k) {
    case "prim":
      return t.n;
    case "ref":
      return (t.key.startsWith("u:") ? t.key.slice(t.key.lastIndexOf(".") + 1).replace(/\$/g, ".") : t.key) + (t.args.length ? `<${t.args.map(typeToString).join(", ")}>` : "");
    case "array":
      return typeToString(t.e) + "[]";
    case "tvar":
      return t.n;
    case "type":
      return `type ${t.key}`;
    case "classlit":
      return `Class<${typeToString(t.of)}>`;
    default:
      return t.k;
  }
}

/** Tag passed to the runtime's string conversion. */
export function strTag(t: JType): string {
  const p = prim(t);
  if (p) return p;
  if (isString(t)) return "String";
  // collections and maps of Double/Float print their numbers as doubles/floats
  if (t.k === "ref" && t.args.length) {
    const fmt = (a: JType | undefined) => {
      const p = a ? prim(a) : null;
      return p === "double" || p === "float" ? p : "";
    };
    if (t.args.length === 2) {
      const k = fmt(t.args[0]);
      const v = fmt(t.args[1]);
      if (k || v) return k === v ? `Object:${k}` : `Object:${k}|${v}`;
      return "Object";
    }
    const last = fmt(t.args[t.args.length - 1]);
    if (last) return `Object:${last}`;
  }
  return "Object";
}

/** Erased signature fragment, for overload name mangling. */
export function erasure(t: JType): string {
  switch (t.k) {
    case "prim":
      return t.n;
    case "ref":
      return t.key.startsWith("u:") ? t.key.slice(t.key.lastIndexOf(".") + 1).replace(/\$/g, "_") : t.key.replace(/\./g, "_");
    case "array":
      return erasure(t.e) + "Arr";
    default:
      return "Object";
  }
}
