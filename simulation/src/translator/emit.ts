/**
 * Emits TypeScript for one Java compilation unit.
 *
 * Design: translated code is ordinary synchronous TypeScript. Time passes inside the simulated
 * SDK (every hardware call costs bus time, and the simulator advances physics inline), so no
 * generator/coroutine transformation is needed. Loop bodies get a `$loop()` call that charges a
 * tiny CPU cost, which guarantees progress and lets the simulator stop runaway loops.
 */
import { relative, dirname } from "node:path";
import { API, parseMembers } from "../sdk/api.ts";
import { apiMember, apiNested, classBody, errAt, JavaProject, TranslationError, type UClass, type UField, type UMethod, type Unit } from "./model.ts";
import { fieldAll, named, type Node } from "./parser.ts";
import { T, erasure, isBoolean, isIntegral, isLossy, isNumeric, isString, prim, promote, promote1, strTag, typeToString, type JType } from "./types.ts";

const RESERVED = new Set(
  "arguments await delete eval export function in let of typeof var with yield async debugger undefined NaN Infinity constructor prototype".split(" "),
);

/** Methods whose Object/varargs parameters receive boxed primitives (so formatting matches Java). */
const BOX_ARGS = new Set([
  "String.format",
  "String.valueOf",
  "Telemetry.addData",
  "Telemetry.Item.addData",
  "Telemetry.Line.addData",
  "Telemetry.Log.add",
  "PrintStream.printf",
  "PrintStream.println",
  "PrintStream.print",
  "PrintWriter.printf",
  "PrintWriter.format",
  "PrintWriter.println",
  "PrintWriter.print",
  "Writer.append",
  "RobotLog.d",
  "RobotLog.i",
  "RobotLog.w",
  "RobotLog.e",
  "RobotLog.v",
  "StringBuilder.append",
]);

interface Local {
  type: JType;
  ts: string;
}

interface Ctx {
  cls: UClass;
  isStatic: boolean;
  scopes: Map<string, Local>[];
  method: UMethod | null;
  typeParams: string[];
  /** Inside a static or instance initializer block (may assign final fields). */
  init?: boolean;
}

interface Ex {
  code: string;
  type: JType;
  /** Lambdas and method references: re-emits the code for a known target type. */
  retarget?: (to: JType) => string;
}

/** The single abstract method of a functional interface type. */
interface Sam {
  /** TS expression for the interface class (prototype source), or "null" for SDK/JDK interfaces. */
  proto: string;
  name: string;
  params: JType[] | null;
  ret: JType;
}

export interface EmittedUnit {
  javaPath: string;
  outPath: string;
  code: string;
  /** lineMap[i] = Java line for TS line i+1 (0 when unknown). */
  lineMap: number[];
}

export interface EmitPaths {
  /** output path of each unit, by Java path */
  outPathOf: (javaPath: string) => string;
  sdkModule: string; // absolute path of src/sdk/index.ts
  rtModule: string; // absolute path of src/translator/runtime.ts
}

class Out {
  lines: string[] = [];
  map: number[] = [];
  depth = 0;
  line(javaLine: number, text: string): void {
    for (const t of text.split("\n")) {
      this.lines.push("  ".repeat(this.depth) + t);
      this.map.push(javaLine);
    }
  }
}

export class UnitEmitter {
  private out = new Out();
  /** Anonymous classes being emitted: the enclosing locals they capture, and their super constructor. */
  private anonCaptured = new Map<UClass, Map<string, Local>[]>();
  private anonSuperCtor = new Map<UClass, UMethod | null>();
  private sdkImports = new Set<string>();
  private userImports = new Map<string, string>(); // tsName -> java path
  readonly errors: TranslationError[] = [];
  private tmp = 0;

  constructor(
    private readonly project: JavaProject,
    private readonly unit: Unit,
    private readonly paths: EmitPaths,
  ) {}

  emit(): EmittedUnit {
    const body = new Out();
    const saved = this.out;
    this.out = body;
    // static imports become module constants, emitted lazily on first use (see staticImportRef)
    for (const c of this.unit.classes) this.emitClassTree(c);
    // interface default methods: copied onto implementing classes once all classes exist
    const all: UClass[] = [];
    const collect = (c: UClass) => {
      all.push(c);
      for (const n of c.nested.values()) collect(n);
    };
    for (const c of this.unit.classes) collect(c);
    for (const c of all) {
      if (c.kind === "interface") continue;
      const withDefaults = this.allInterfaces(c)
        .map((k) => this.project.classes.get(k))
        .filter((u): u is UClass => !!u && u.hasDefaults);
      // deferred while an interface's module is still loading (import cycles)
      if (withDefaults.length) this.line(c.node, `__j.mixDefaultsWhenReady(() => ${c.tsName}, () => [${withDefaults.map((u) => this.typeRefU(u, c.node)).join(", ")}]);`);
    }
    this.line(null, "__j.flushMixins();");
    this.out = saved;

    const head = new Out();
    head.line(0, `// Generated from ${this.unit.path.split("/").slice(-3).join("/")} by the BIOBUZZ sim translator. Do not edit.`);
    const outPath = this.paths.outPathOf(this.unit.path);
    head.line(0, `import * as __j from ${JSON.stringify(rel(outPath, this.paths.rtModule))};`);
    const sdk = [...this.sdkImports, "$loop"].sort();
    head.line(0, `import { ${sdk.join(", ")} } from ${JSON.stringify(rel(outPath, this.paths.sdkModule))};`);
    for (const [ts, jp] of [...this.userImports].sort()) {
      head.line(0, `import { ${ts} } from ${JSON.stringify(rel(outPath, this.paths.outPathOf(jp)))};`);
    }
    for (const l of this.staticConsts) head.line(0, l);
    head.line(0, "");
    return {
      javaPath: this.unit.path,
      outPath,
      code: [...head.lines, ...body.lines].join("\n") + "\n",
      lineMap: [...head.map, ...body.map],
    };
  }

  private fail(n: Node, msg: string): never {
    throw errAt(this.unit, n, msg);
  }

  private report(e: unknown): void {
    if (e instanceof TranslationError) this.errors.push(e);
    else throw e;
  }

  // ===================================================================================== classes

  private emitClassTree(c: UClass): void {
    try {
      this.emitClass(c);
    } catch (e) {
      this.report(e);
    }
    for (const n of c.nested.values()) this.emitClassTree(n);
  }

  private line(n: Node | null, text: string): void {
    this.out.line(n ? n.startPosition.row + 1 : 0, text);
  }

  private emitClass(c: UClass): void {
    const ln = c.node;
    let ext = "";
    if (c.kind === "enum") ext = " extends __j.JEnum";
    else if (c.kind === "interface") ext = "";
    else if (c.superKey) ext = ` extends ${this.typeRef(c.superKey, c.superNode!)}`;
    else ext = " extends __j.JObject";
    const abs = c.isAbstract && c.kind === "class" ? "abstract " : "";
    this.line(ln, `${c.anon ? "" : "export "}${abs}class ${c.tsName}${ext} {`);
    this.out.depth++;

    // runtime type info: interfaces, for instanceof against user interfaces
    const ifaces = this.allInterfaces(c);
    if (ifaces.length) this.line(ln, `static __ifaces = ${JSON.stringify(ifaces)};`);
    if (c.anon) this.line(ln, "static __anon = true;");

    const ann = c.annotations;
    const opAnn = ann.get("Autonomous") ?? ann.get("TeleOp");
    if (opAnn) {
      const args: Record<string, string> = {};
      const al = opAnn.childForFieldName("arguments");
      if (al)
        for (const p of named(al)) {
          if (p.type === "element_value_pair") args[p.childForFieldName("key")!.text] = this.constString(p.childForFieldName("value")!);
          else args["name"] = this.constString(p);
        }
      const meta = {
        kind: ann.has("Autonomous") ? "autonomous" : "teleop",
        name: args["name"] ?? c.simple,
        group: args["group"] ?? "",
        preselectTeleOp: args["preselectTeleOp"] ?? "",
        disabled: ann.has("Disabled"),
        javaClass: c.key.slice(2),
      };
      this.line(opAnn, `static __opmode = ${JSON.stringify(meta)};`);
    }

    // inner (non-static) classes hold their enclosing instance, set just before construction
    if (!c.isStatic && c.kind === "class") this.line(ln, `$outer: any = __j.peekOuter();`);

    if (c.kind === "enum") this.emitEnumConstants(c);

    // fields
    for (const f of c.fields.values()) {
      try {
        this.emitField(c, f);
      } catch (e) {
        this.report(e);
      }
    }

    // static initializer blocks
    const body = classBody(c);
    const members = c.kind === "enum" ? named(named(body).find((m) => m.type === "enum_body_declarations") ?? body) : named(body);
    for (const m of members) {
      if (m.type === "static_initializer") {
        const ctx = this.newCtx(c, true, null);
        ctx.init = true;
        this.line(m, "static {");
        this.out.depth++;
        this.emitBlockBody(ctx, named(m)[0]!);
        this.out.depth--;
        this.line(m, "}");
      }
    }

    // constructors
    if (c.kind !== "interface") {
      const anonSuper = c.anon ? this.anonSuperCtor.get(c) : undefined;
      if (anonSuper) {
        // anonymous class with constructor arguments: they go to the chosen superclass constructor
        this.line(ln, `$ctor(...a: any[]): this {`);
        this.out.depth++;
        this.line(ln, `(super.${anonSuper.tsName} as any)(...a);`);
        this.emitInstanceInits(c);
        this.line(ln, "return this;");
        this.out.depth--;
        this.line(ln, "}");
      } else if (c.ctors.length === 0) {
        this.line(ln, `$ctor(): this {`);
        this.out.depth++;
        if (c.kind !== "enum") this.line(ln, `super.$ctor${this.superNoArgCtor(c, ln)}();`);
        this.emitInstanceInits(c);
        this.line(ln, "return this;");
        this.out.depth--;
        this.line(ln, "}");
      }
      for (const k of c.ctors) {
        try {
          this.emitCtor(c, k);
        } catch (e) {
          this.report(e);
        }
      }
    }

    // methods
    for (const ms of c.methods.values()) {
      for (const m of ms) {
        try {
          this.emitMethod(c, m);
        } catch (e) {
          this.report(e);
        }
      }
    }

    this.out.depth--;
    this.line(ln, "}");
  }

  private allInterfaces(c: UClass): string[] {
    const out = new Set<string>();
    const add = (k: string) => {
      out.add(k);
      const u = this.project.classes.get(k);
      if (u) for (const i of u.interfaces) add(i);
      for (const s of API[k]?.supers ?? []) add(s);
    };
    for (const i of c.interfaces) add(i);
    return [...out];
  }

  private superNoArgCtor(c: UClass, n: Node): string {
    const s = this.project.superOf(c);
    if (!s) return "";
    if (s.ctors.length === 0) return "";
    const k = s.ctors.find((x) => x.params.length === 0);
    if (!k) this.fail(n, `superclass ${s.simple} has no no-argument constructor`);
    return k.tsName.slice("$ctor".length);
  }

  private constString(n: Node): string {
    if (n.type === "string_literal") return decodeJavaString(n);
    if (n.type === "binary_expression") return this.constString(n.childForFieldName("left")!) + this.constString(n.childForFieldName("right")!);
    return n.text;
  }

  private emitEnumConstants(c: UClass): void {
    const body = c.node.childForFieldName("body")!;
    let ord = 0;
    const names: string[] = [];
    for (const m of named(body)) {
      if (m.type !== "enum_constant") continue;
      const name = m.childForFieldName("name")!.text;
      names.push(name);
      if (m.childForFieldName("body")) this.fail(m, "enum constants with bodies are not supported");
      const argsNode = m.childForFieldName("arguments");
      const ctx = this.newCtx(c, true, null);
      const args = argsNode ? named(argsNode).map((a) => this.expr(ctx, a)) : [];
      const k = this.pickCtor(c, args, m);
      const ctorName = k ? k.tsName : "$ctor";
      this.line(m, `static readonly ${safeName(name)}: ${c.tsName} = new ${c.tsName}(${JSON.stringify(name)}, ${ord++}).${ctorName}(${args.map((a) => a.code).join(", ")});`);
    }
    this.line(c.node, `static values(): ${c.tsName}[] { return [${names.map((n) => `${c.tsName}.${safeName(n)}`).join(", ")}]; }`);
    this.line(c.node, `static valueOf(name: string): ${c.tsName} { const v = ${c.tsName}.values().find((e) => e.name() === name); if (!v) throw new __j.IllegalArgumentException("No enum constant " + name); return v; }`);
  }

  private emitField(c: UClass, f: UField): void {
    const d = f.decl;
    const value = d.childForFieldName("value");
    const st = f.isStatic ? "static " : "";
    let init: string;
    if (value) {
      const ctx = this.newCtx(c, f.isStatic, null);
      const v = value.type === "array_initializer" ? this.arrayInit(ctx, value, f.type) : this.expr(ctx, value);
      this.checkAssign(v, f.type, value);
      init = this.coerce(v, f.type);
    } else init = defaultValue(f.type);
    this.line(d, `${st}${f.tsName}: ${this.tsType(f.type)} = ${init};`);
  }

  private emitCtor(c: UClass, k: UMethod): void {
    const ctx = this.newCtx(c, false, k);
    for (const p of k.params) this.declareLocal(ctx, p.name, p.type, k.node);
    const params = k.params.map((p) => `${p.varargs ? "..." : ""}${this.localName(ctx, p.name)}: ${this.tsType(p.type)}`).join(", ");
    this.line(k.node, `${k.tsName}(${params}): this {`);
    this.out.depth++;
    const body = k.node.childForFieldName("body")!;
    const stmts = named(body);
    const first = stmts[0];
    const explicit = first?.type === "explicit_constructor_invocation";
    if (!explicit && c.kind !== "enum") this.line(k.node, `super.$ctor${this.superNoArgCtor(c, k.node)}();`);
    // instance initializers run after super(...), but not in constructors that delegate with this(...)
    if (!explicit) this.emitInstanceInits(c);
    for (const s of stmts) {
      try {
        if (s.type === "explicit_constructor_invocation") {
          this.explicitCtorCall(ctx, s);
          if (s.childForFieldName("constructor")!.type !== "this") this.emitInstanceInits(c);
        } else this.stmt(ctx, s);
      } catch (e) {
        this.report(e);
      }
    }
    this.line(k.node, "return this;");
    this.out.depth--;
    this.line(k.node, "}");
  }

  private emitInstanceInits(c: UClass): void {
    for (const b of c.instanceInits) {
      const ctx = this.newCtx(c, false, null);
      ctx.init = true;
      this.line(b, "{");
      this.out.depth++;
      this.emitBlockBody(ctx, b);
      this.out.depth--;
      this.line(b, "}");
    }
  }

  private explicitCtorCall(ctx: Ctx, s: Node): void {
    const ctorKw = s.childForFieldName("constructor")!;
    const args = named(s.childForFieldName("arguments")!).map((a) => this.expr(ctx, a));
    if (ctorKw.type === "this") {
      const k = this.pickCtor(ctx.cls, args, s);
      this.line(s, `this.${k ? k.tsName : "$ctor"}(${args.map((a) => a.code).join(", ")});`);
    } else {
      const sup = this.project.superOf(ctx.cls);
      if (sup) {
        const k = this.pickCtor(sup, args, s);
        this.line(s, `super.${k ? k.tsName : "$ctor"}(${args.map((a) => a.code).join(", ")});`);
      } else {
        // API superclass (e.g. an exception)
        this.line(s, `super.$ctor(${args.map((a) => a.code).join(", ")});`);
      }
    }
  }

  private emitMethod(c: UClass, m: UMethod): void {
    const ctx = this.newCtx(c, m.isStatic, m);
    for (const p of m.params) this.declareLocal(ctx, p.name, p.type, m.node);
    const params = m.params.map((p) => `${p.varargs ? "..." : ""}${this.localName(ctx, p.name)}: ${this.tsType(p.type)}`).join(", ");
    const st = m.isStatic ? "static " : "";
    const body = m.node.childForFieldName("body");
    const ret = this.tsType(m.ret);
    if (!body) {
      if (c.kind === "class") this.line(m.node, `abstract ${m.tsName}(${params}): ${ret};`);
      return;
    }
    this.line(m.node, `${st}${m.tsName}(${params}): ${ret} {`);
    this.out.depth++;
    this.emitBlockBody(ctx, body);
    this.out.depth--;
    this.line(m.node, "}");
  }

  // ===================================================================================== scopes

  private newCtx(cls: UClass, isStatic: boolean, method: UMethod | null): Ctx {
    // an anonymous class sees the locals of the code that creates it (and of enclosing anonymous classes)
    const captured: Map<string, Local>[] = [];
    for (let c: UClass | null = cls; c?.anon; c = c.outer) captured.unshift(...(this.anonCaptured.get(c) ?? []));
    const typeParams = [...(method?.typeParams ?? []), ...(cls.anon ? cls.typeParams : [])];
    return { cls, isStatic, scopes: [...captured.map((m) => new Map(m)), new Map()], method, typeParams };
  }

  private declareLocal(ctx: Ctx, name: string, type: JType, n: Node): string {
    const top = ctx.scopes[ctx.scopes.length - 1]!;
    let ts = RESERVED.has(name) ? `${name}$` : name;
    // avoid clashing with an SDK import of the same name
    if (this.sdkImports.has(ts)) ts = `${ts}$`;
    top.set(name, { type, ts });
    void n;
    return ts;
  }

  private localName(ctx: Ctx, name: string): string {
    return this.findLocal(ctx, name)!.ts;
  }

  private findLocal(ctx: Ctx, name: string): Local | null {
    for (let i = ctx.scopes.length - 1; i >= 0; i--) {
      const l = ctx.scopes[i]!.get(name);
      if (l) return l;
    }
    return null;
  }

  private push(ctx: Ctx): void {
    ctx.scopes.push(new Map());
  }
  private pop(ctx: Ctx): void {
    ctx.scopes.pop();
  }

  // ===================================================================================== statements

  private emitBlockBody(ctx: Ctx, block: Node): void {
    this.push(ctx);
    for (const s of named(block)) {
      try {
        this.stmt(ctx, s);
      } catch (e) {
        this.report(e);
      }
    }
    this.pop(ctx);
  }

  /** Emits a statement used as a loop/if body, always braced. */
  private bodyStmt(ctx: Ctx, s: Node, prefix: string[] = []): void {
    this.out.depth++;
    for (const p of prefix) this.line(s, p);
    if (s.type === "block") this.emitBlockBody(ctx, s);
    else {
      this.push(ctx);
      this.stmt(ctx, s);
      this.pop(ctx);
    }
    this.out.depth--;
  }

  private stmt(ctx: Ctx, s: Node): void {
    switch (s.type) {
      case "line_comment":
      case "block_comment":
        return;
      case ";":
      case "empty_statement":
        return;
      case "block":
        this.line(s, "{");
        this.out.depth++;
        this.emitBlockBody(ctx, s);
        this.out.depth--;
        this.line(s, "}");
        return;
      case "local_variable_declaration":
        return this.localDecl(ctx, s);
      case "expression_statement": {
        const e = named(s)[0]!;
        this.line(s, this.exprStmt(ctx, e) + ";");
        return;
      }
      case "if_statement": {
        const cond = this.cond(ctx, s.childForFieldName("condition")!);
        this.line(s, `if (${cond}) {`);
        this.bodyStmt(ctx, s.childForFieldName("consequence")!);
        let alt = s.childForFieldName("alternative");
        while (alt) {
          if (alt.type === "if_statement") {
            this.line(alt, `} else if (${this.cond(ctx, alt.childForFieldName("condition")!)}) {`);
            this.bodyStmt(ctx, alt.childForFieldName("consequence")!);
            alt = alt.childForFieldName("alternative");
          } else {
            this.line(alt, "} else {");
            this.bodyStmt(ctx, alt);
            alt = null;
          }
        }
        this.line(s, "}");
        return;
      }
      case "while_statement": {
        this.line(s, `while (${this.cond(ctx, s.childForFieldName("condition")!)}) {`);
        this.bodyStmt(ctx, s.childForFieldName("body")!, ["$loop();"]);
        this.line(s, "}");
        return;
      }
      case "do_statement": {
        this.line(s, "do {");
        this.bodyStmt(ctx, s.childForFieldName("body")!, ["$loop();"]);
        this.line(s, `} while (${this.cond(ctx, s.childForFieldName("condition")!)});`);
        return;
      }
      case "for_statement": {
        this.push(ctx);
        const inits = fieldAll(s, "init");
        let init = "";
        if (inits.length === 1 && inits[0]!.type === "local_variable_declaration") init = this.localDeclInline(ctx, inits[0]!);
        else init = inits.map((i) => this.exprStmt(ctx, i)).join(", ");
        const condNode = s.childForFieldName("condition");
        const cond = condNode ? this.boolExpr(ctx, condNode) : "";
        const upd = fieldAll(s, "update")
          .map((u) => this.exprStmt(ctx, u))
          .join(", ");
        this.line(s, `for (${init}; ${cond}; ${upd}) {`);
        this.bodyStmt(ctx, s.childForFieldName("body")!, ["$loop();"]);
        this.line(s, "}");
        this.pop(ctx);
        return;
      }
      case "enhanced_for_statement": {
        const it = this.expr(ctx, s.childForFieldName("value")!);
        let elem: JType = this.project.resolveType(ctx.cls, s.childForFieldName("type")!, ctx.typeParams);
        if (s.childForFieldName("dimensions")) elem = { k: "array", e: elem };
        if (elem.k === "unknown") elem = this.elementType(it.type);
        this.push(ctx);
        const name = this.declareLocal(ctx, s.childForFieldName("name")!.text, elem, s);
        this.line(s, `for (const ${name} of ${it.code}) {`);
        this.bodyStmt(ctx, s.childForFieldName("body")!, ["$loop();"]);
        this.line(s, "}");
        this.pop(ctx);
        return;
      }
      case "return_statement": {
        const v = named(s)[0];
        if (!v) return this.line(s, "return;");
        const e = this.expr(ctx, v);
        const ret = ctx.method?.ret ?? T.unknown;
        this.checkAssign(e, ret, v);
        this.line(s, `return ${this.coerce(e, ret)};`);
        return;
      }
      case "break_statement":
      case "continue_statement": {
        const label = named(s)[0];
        this.line(s, `${s.type === "break_statement" ? "break" : "continue"}${label ? " " + label.text : ""};`);
        return;
      }
      case "labeled_statement": {
        const label = named(s)[0]!;
        this.line(s, `${label.text}:`);
        this.stmt(ctx, named(s)[1]!);
        return;
      }
      case "throw_statement": {
        this.line(s, `throw ${this.expr(ctx, named(s)[0]!).code};`);
        return;
      }
      case "try_statement":
        return this.tryStmt(ctx, s);
      case "try_with_resources_statement":
        this.fail(s, "try-with-resources is not supported");
      case "switch_expression":
      case "switch_statement":
        return this.switchStmt(ctx, s);
      case "synchronized_statement": {
        // single-threaded simulation: the lock is irrelevant
        this.line(s, "{");
        this.bodyStmt(ctx, s.childForFieldName("body") ?? named(s).at(-1)!);
        this.line(s, "}");
        return;
      }
      case "assert_statement":
        // assertions are disabled on the robot
        this.line(s, "// assert (disabled on the robot)");
        return;
      case "local_class_declaration":
      case "class_declaration":
        this.fail(s, "local classes are not supported");
      case "yield_statement":
        this.fail(s, "switch expressions with yield are not supported");
      default:
        this.fail(s, `unsupported statement: ${s.type}`);
    }
  }

  private localDecl(ctx: Ctx, s: Node): void {
    this.line(s, this.localDeclInline(ctx, s) + ";");
  }

  private localDeclInline(ctx: Ctx, s: Node): string {
    const typeNode = s.childForFieldName("type")!;
    const base = this.project.resolveType(ctx.cls, typeNode, ctx.typeParams);
    const parts: string[] = [];
    for (const d of fieldAll(s, "declarator")) {
      let type = base;
      if (d.childForFieldName("dimensions")) type = { k: "array", e: type };
      const value = d.childForFieldName("value");
      let init = "";
      if (value) {
        const v = value.type === "array_initializer" ? this.arrayInit(ctx, value, type) : this.expr(ctx, value);
        if (typeNode.text === "var") type = v.type;
        this.checkAssign(v, type, value);
        init = ` = ${this.coerce(v, type)}`;
      }
      const name = this.declareLocal(ctx, d.childForFieldName("name")!.text, type, d);
      parts.push(`${name}: ${this.tsType(type)}${init}`);
    }
    return `let ${parts.join(", ")}`;
  }

  private tryStmt(ctx: Ctx, s: Node): void {
    this.line(s, "try {");
    this.bodyStmt(ctx, s.childForFieldName("body")!);
    const catches = named(s).filter((c) => c.type === "catch_clause");
    const fin = named(s).find((c) => c.type === "finally_clause");
    if (catches.length) {
      const ev = `$e${this.tmp++}`;
      this.line(s, `} catch (${ev}) {`);
      this.out.depth++;
      this.line(s, `if (__j.isSimSignal(${ev})) throw ${ev};`);
      const wv = `$x${this.tmp++}`;
      this.line(s, `const ${wv}: any = __j.wrapEx(${ev});`);
      let first = true;
      for (const c of catches) {
        const p = named(c).find((x) => x.type === "catch_formal_parameter")!;
        const ct = named(p).find((x) => x.type === "catch_type")!;
        const types = named(ct).map((t) => this.project.resolveType(ctx.cls, t, ctx.typeParams));
        const test = types.map((t) => this.instanceTest(wv, t, ct)).join(" || ");
        this.line(c, `${first ? "if" : "} else if"} (${test}) {`);
        first = false;
        this.push(ctx);
        const name = this.declareLocal(ctx, p.childForFieldName("name")!.text, types.length === 1 ? types[0]! : T.object, p);
        this.out.depth++;
        this.line(c, `const ${name} = ${wv};`);
        this.out.depth--;
        this.bodyStmt(ctx, c.childForFieldName("body")!);
        this.pop(ctx);
      }
      this.line(s, `} else throw ${ev};`);
      this.out.depth--;
    }
    if (fin) {
      this.line(fin, "} finally {");
      this.bodyStmt(ctx, named(fin)[0]!);
    }
    this.line(s, "}");
  }

  private switchStmt(ctx: Ctx, s: Node): void {
    const cond = this.expr(ctx, s.childForFieldName("condition")!);
    const block = s.childForFieldName("body")!;
    this.line(s, `switch (${cond.code}) {`);
    this.out.depth++;
    this.push(ctx);
    for (const g of named(block)) {
      if (g.type === "switch_block_statement_group") {
        for (const lab of named(g).filter((x) => x.type === "switch_label")) this.line(lab, this.switchLabel(ctx, lab, cond.type) + ":");
        this.out.depth++;
        for (const st of named(g).filter((x) => x.type !== "switch_label")) {
          try {
            this.stmt(ctx, st);
          } catch (e) {
            this.report(e);
          }
        }
        this.out.depth--;
      } else if (g.type === "switch_rule") {
        const lab = named(g).find((x) => x.type === "switch_label")!;
        const labels = this.switchLabel(ctx, lab, cond.type);
        this.line(g, labels + ": {");
        const body = named(g).find((x) => x.type !== "switch_label")!;
        this.out.depth++;
        if (body.type === "expression_statement" || body.type === "throw_statement") this.stmt(ctx, body);
        else if (body.type === "block") this.emitBlockBody(ctx, body);
        else this.fail(body, "switch rules must be statements in a switch statement");
        this.line(g, "break;");
        this.out.depth--;
        this.line(g, "}");
      } else if (g.type !== "line_comment" && g.type !== "block_comment") this.fail(g, `unsupported switch element ${g.type}`);
    }
    this.pop(ctx);
    this.out.depth--;
    this.line(s, "}");
  }

  private switchLabel(ctx: Ctx, lab: Node, condType: JType): string {
    const vals = named(lab);
    if (vals.length === 0) return "default";
    return vals
      .map((v) => {
        if (v.type === "identifier" && condType.k === "ref") {
          // enum constant, unqualified in Java
          const owner = condType.key;
          return `case ${this.typeRef(owner, v)}.${safeName(v.text)}`;
        }
        return `case ${this.expr(ctx, v).code}`;
      })
      .join(": ");
  }

  private cond(ctx: Ctx, paren: Node): string {
    const inner = paren.type === "parenthesized_expression" ? named(paren)[0]! : paren;
    return this.boolExpr(ctx, inner);
  }

  private boolExpr(ctx: Ctx, n: Node): string {
    const e = this.expr(ctx, n);
    if (!isBoolean(e.type) && e.type.k !== "unknown") this.fail(n, `incompatible types: ${typeToString(e.type)} cannot be converted to boolean`);
    return e.code;
  }

  /** An expression used as a statement (assignments, calls, ++). */
  private exprStmt(ctx: Ctx, e: Node): string {
    if (e.type === "update_expression") return this.updateExpr(ctx, e).code;
    return this.expr(ctx, e).code;
  }

  // ===================================================================================== expressions

  expr(ctx: Ctx, n: Node): Ex {
    switch (n.type) {
      case "parenthesized_expression": {
        const e = this.expr(ctx, named(n)[0]!);
        return { code: `(${e.code})`, type: e.type };
      }
      case "decimal_integer_literal":
      case "hex_integer_literal":
      case "octal_integer_literal":
      case "binary_integer_literal":
        return intLiteral(n.text);
      case "decimal_floating_point_literal":
      case "hex_floating_point_literal": {
        let t = n.text.replace(/_/g, "");
        let type = T.double;
        if (/[fF]$/.test(t)) {
          type = T.float;
          t = t.slice(0, -1);
        } else if (/[dD]$/.test(t)) t = t.slice(0, -1);
        if (t.startsWith(".")) t = "0" + t;
        if (t.endsWith(".")) t = t + "0";
        return { code: String(Number(t)) === "NaN" ? t : t, type };
      }
      case "true":
      case "false":
        return { code: n.type, type: T.boolean };
      case "null_literal":
        return { code: "null", type: T.null };
      case "character_literal":
        return { code: String(decodeJavaChar(n.text)), type: T.char };
      case "string_literal":
        if (n.text.startsWith('"""')) this.fail(n, "text blocks are not supported");
        return { code: JSON.stringify(decodeJavaString(n)), type: T.string };
      case "this":
        if (ctx.isStatic) this.fail(n, "non-static variable this cannot be referenced from a static context");
        return { code: "this", type: { k: "ref", key: ctx.cls.key, args: [] } };
      case "identifier":
        return this.identifier(ctx, n);
      case "field_access":
        return this.fieldAccess(ctx, n);
      case "scoped_identifier":
        return this.scopedIdentifier(ctx, n);
      case "method_invocation":
        return this.call(ctx, n);
      case "object_creation_expression":
        return this.newObject(ctx, n);
      case "array_creation_expression":
        return this.newArray(ctx, n);
      case "array_access": {
        const a = this.expr(ctx, n.childForFieldName("array")!);
        const i = this.expr(ctx, n.childForFieldName("index")!);
        const et = a.type.k === "array" ? a.type.e : T.unknown;
        return { code: `${a.code}[__j.ci(${a.code}, ${i.code})]`, type: et };
      }
      case "assignment_expression":
        return this.assign(ctx, n);
      case "binary_expression":
        return this.binary(ctx, n);
      case "unary_expression":
        return this.unary(ctx, n);
      case "update_expression":
        return this.updateExpr(ctx, n);
      case "ternary_expression": {
        const c = this.boolExpr(ctx, n.childForFieldName("condition")!);
        const a = this.expr(ctx, n.childForFieldName("consequence")!);
        const b = this.expr(ctx, n.childForFieldName("alternative")!);
        let type = a.type;
        if (isNumeric(a.type) && isNumeric(b.type)) type = promote(a.type, b.type);
        else if (a.type.k === "null") type = b.type;
        return { code: `(${c} ? ${a.code} : ${b.code})`, type };
      }
      case "cast_expression":
        return this.castExpr(ctx, n);
      case "instanceof_expression": {
        const v = this.expr(ctx, n.childForFieldName("left")!);
        const tn = n.childForFieldName("right")!;
        const t = this.project.resolveType(ctx.cls, tn, ctx.typeParams);
        if (n.childForFieldName("name") || named(n).some((c) => c.type === "record_pattern"))
          this.fail(n, "instanceof patterns are not supported; cast explicitly");
        return { code: `(${this.instanceTest(v.code, t, tn)})`, type: T.boolean };
      }
      case "class_literal": {
        const t = this.project.resolveType(ctx.cls, named(n)[0]!, ctx.typeParams);
        if (t.k !== "ref") this.fail(n, `unsupported class literal ${n.text}`);
        return { code: this.typeRef(t.key, n), type: { k: "classlit", of: t } };
      }
      case "lambda_expression":
        return this.lambda(ctx, n);
      case "method_reference":
        return this.methodRef(ctx, n);
      case "array_initializer":
        return this.arrayInit(ctx, n, T.unknown);
      case "super":
        return { code: "super", type: ctx.cls.superKey ? { k: "ref", key: ctx.cls.superKey, args: [] } : T.object };
      case "switch_expression":
        this.fail(n, "switch expressions are not supported; use a switch statement");
      default:
        this.fail(n, `unsupported expression: ${n.type}`);
    }
  }

  private instanceTest(code: string, t: JType, n: Node): string {
    if (t.k !== "ref") this.fail(n, `unsupported instanceof type ${typeToString(t)}`);
    const uc = this.project.classes.get(t.key);
    if (uc && uc.kind === "interface") return `__j.impl(${code}, ${JSON.stringify(t.key)})`;
    return `${code} instanceof ${this.typeRef(t.key, n)}`;
  }

  // ------------------------------------------------------------------ names

  private identifier(ctx: Ctx, n: Node): Ex {
    const name = n.text;
    const local = this.findLocal(ctx, name);
    if (local) return { code: local.ts, type: local.type };
    const f = this.lookupField(ctx, name, n);
    if (f) return f;
    // static imports
    const si = this.unit.staticImports.get(name);
    if (si) return this.staticMember(si.ownerKey, si.member, n, true);
    for (const owner of this.unit.staticWildcards) {
      if (this.hasStaticField(owner, name)) return this.staticMember(owner, name, n, true);
    }
    // a type used as a qualifier
    const t = this.project.lookupTypeName(ctx.cls, this.unit, name, ctx.typeParams);
    if (t && t.k === "ref") return { code: this.typeRef(t.key, n), type: { k: "type", key: t.key } };
    this.fail(n, `cannot find symbol: ${name}`);
  }

  private hasStaticField(owner: string, name: string): boolean {
    const uc = this.project.classes.get(owner);
    if (uc) return uc.fields.get(name)?.isStatic === true || uc.enumConstants.includes(name);
    return apiMember(owner, name, true, true) !== null;
  }

  /** Unqualified field: this class, its superclasses (user then API), then outer classes. */
  private lookupField(ctx: Ctx, name: string, n: Node): Ex | null {
    for (let c: UClass | null = ctx.cls, depth = 0; c; c = c.outer, depth++) {
      // user hierarchy
      for (let k: UClass | null = c; k; k = this.project.superOf(k)) {
        if (k.kind === "enum" && k.enumConstants.includes(name)) return { code: `${this.typeRefU(k, n)}.${safeName(name)}`, type: { k: "ref", key: k.key, args: [] } };
        const f = k.fields.get(name);
        if (f) {
          if (f.isStatic) return { code: `${this.typeRefU(f.owner, n)}.${f.tsName}`, type: f.type };
          return { code: `${this.outerPath(ctx, depth, n, `non-static variable ${name}`)}.${f.tsName}`, type: f.type };
        }
        // interface constants
        for (const ik of k.interfaces) {
          const ic = this.project.classes.get(ik);
          const icf = ic?.fields.get(name);
          if (icf) return { code: `${this.typeRefU(ic!, n)}.${icf.tsName}`, type: icf.type };
        }
        if (!this.project.superOf(k) && k.superKey) {
          const am = apiMember(k.superKey, name, false, true);
          if (am) return { code: `${this.outerPath(ctx, depth, n, `non-static variable ${name}`)}.${name}`, type: this.apiType(am.type, [], n) };
          const sm = apiMember(k.superKey, name, true, true);
          if (sm) return { code: `${this.typeRef(sm.owner, n)}.${name}`, type: this.apiType(sm.type, [], n) };
        }
      }
    }
    return null;
  }

  /**
   * Code for the instance `depth` levels out: this, this.$outer, this.$outer.$outer... Only inner
   * (non-static) classes have an enclosing instance.
   */
  private outerPath(ctx: Ctx, depth: number, n: Node, what: string): string {
    if (ctx.isStatic) this.fail(n, `${what} cannot be referenced from a static context`);
    let code = "this";
    let c: UClass = ctx.cls;
    for (let i = 0; i < depth; i++) {
      if (c.isStatic || !c.outer) this.fail(n, `${what} cannot be referenced from a static context`);
      code += ".$outer";
      c = c.outer;
    }
    return code;
  }

  /** Is `k` the class `target` or a subclass of it? */
  private isSameOrSub(k: UClass, target: UClass): boolean {
    for (let c: UClass | null = k; c; c = this.project.superOf(c)) if (c === target) return true;
    return false;
  }

  private staticMember(owner: string, member: string, n: Node, isField: boolean): Ex {
    const uc = this.project.classes.get(owner);
    if (uc) {
      if (uc.enumConstants.includes(member)) return { code: `${this.typeRefU(uc, n)}.${safeName(member)}`, type: { k: "ref", key: uc.key, args: [] } };
      const f = uc.fields.get(member);
      if (f && f.isStatic) return { code: `${this.typeRefU(uc, n)}.${f.tsName}`, type: f.type };
      const nested = uc.nested.get(member);
      if (nested) return { code: this.typeRefU(nested, n), type: { k: "type", key: nested.key } };
      if (!isField) return { code: `${this.typeRefU(uc, n)}`, type: { k: "type", key: uc.key } };
      this.fail(n, `cannot find static member ${member} of ${uc.simple}`);
    }
    const nested = apiNested(owner, member);
    if (nested) return { code: this.typeRef(nested, n), type: { k: "type", key: nested } };
    const am = apiMember(owner, member, true, isField ? true : undefined);
    if (!am) this.fail(n, `${owner}.${member} is not supported by the simulated SDK`);
    return { code: `${this.typeRef(am.owner, n)}.${member}`, type: this.apiType(am.type, [], n) };
  }

  private scopedIdentifier(ctx: Ctx, n: Node): Ex {
    // a.b.c in expression position: field accesses or a qualified type name
    const scope = n.childForFieldName("scope")!;
    const name = n.childForFieldName("name")!;
    let recv: Ex;
    try {
      recv = this.expr(ctx, scope);
    } catch (e) {
      const k = this.project.typeKeyForFqn(n.text);
      if (k) return { code: this.typeRef(k, n), type: { k: "type", key: k } };
      throw e;
    }
    return this.member(ctx, recv, name.text, n);
  }

  private fieldAccess(ctx: Ctx, n: Node): Ex {
    const obj = n.childForFieldName("object")!;
    const field = n.childForFieldName("field")!;
    if (field.type === "this") {
      // Outer.this
      for (let c: UClass | null = ctx.cls, depth = 0; c; c = c.outer, depth++)
        if (c.simple === obj.text) return { code: this.outerPath(ctx, depth, n, "this"), type: { k: "ref", key: c.key, args: [] } };
      this.fail(n, `not an enclosing class: ${obj.text}`);
    }
    if (obj.type === "super") {
      const f = this.lookupField({ ...ctx, cls: this.project.superOf(ctx.cls) ?? ctx.cls }, field.text, n);
      if (f) return f;
    }
    let recv: Ex;
    try {
      recv = this.expr(ctx, obj);
    } catch (e) {
      // maybe a fully qualified type name
      const k = this.project.typeKeyForFqn(n.text);
      if (k) return { code: this.typeRef(k, n), type: { k: "type", key: k } };
      throw e;
    }
    return this.member(ctx, recv, field.text, n);
  }

  /** recv.name where name is a field, a nested type, or an enum constant. */
  private member(ctx: Ctx, recv: Ex, name: string, n: Node): Ex {
    const t = recv.type;
    if (t.k === "type") return this.staticMember(t.key, name, n, true);
    if (t.k === "array") {
      if (name === "length") return { code: `${recv.code}.length`, type: T.int };
      this.fail(n, `arrays have no field ${name}`);
    }
    if (t.k === "ref") {
      const uc = this.project.classes.get(t.key);
      if (uc) {
        for (let k: UClass | null = uc; k; k = this.project.superOf(k)) {
          const f = k.fields.get(name);
          if (f) return { code: f.isStatic ? `${this.typeRefU(k, n)}.${f.tsName}` : `${recv.code}.${f.tsName}`, type: f.isStatic ? f.type : this.substMember(f.type, t, k, []) };
          if (!this.project.superOf(k) && k.superKey) {
            const am = apiMember(k.superKey, name, false, true);
            if (am) return { code: `${recv.code}.${name}`, type: this.apiType(am.type, [], n) };
          }
        }
        this.fail(n, `cannot find symbol: field ${name} in ${uc.simple}`);
      }
      const am = apiMember(t.key, name, false, true) ?? apiMember(t.key, name, true, true);
      if (!am) this.fail(n, `${typeToString(t)}.${name} is not supported by the simulated SDK`);
      return { code: `${recv.code}.${name}`, type: this.apiType(am.type, t.args, n) };
    }
    return { code: `${recv.code}.${name}`, type: T.unknown };
  }

  // ------------------------------------------------------------------ calls

  private call(ctx: Ctx, n: Node): Ex {
    const objNode = n.childForFieldName("object");
    const name = n.childForFieldName("name")!.text;
    const argNodes = named(n.childForFieldName("arguments")!);
    const args = argNodes.map((a) => this.expr(ctx, a));
    if (n.childForFieldName("type_arguments")) {
      /* explicit generic args are erased */
    }

    if (!objNode) return this.unqualifiedCall(ctx, name, args, n);

    if (objNode.type === "super") {
      const sup = this.project.superOf(ctx.cls);
      if (sup) {
        const m = this.resolveUserMethod(sup, name, args, n, false);
        if (m) return { code: `super.${m.tsName}(${this.userArgs(m, args)})`, type: m.ret };
      }
      if (ctx.cls.superKey) {
        const am = apiMember(ctx.cls.superKey, name, false, false);
        if (am) return { code: `super.${name}(${args.map((a) => a.code).join(", ")})`, type: this.apiType(am.type, [], n, args) };
      }
      this.fail(n, `cannot find symbol: method ${name} in superclass`);
    }

    let recv: Ex;
    try {
      recv = this.expr(ctx, objNode);
    } catch (e) {
      const k = this.project.typeKeyForFqn(objNode.text);
      if (!k) throw e;
      recv = { code: this.typeRef(k, objNode), type: { k: "type", key: k } };
    }
    return this.methodOn(ctx, recv, name, args, n);
  }

  private unqualifiedCall(ctx: Ctx, name: string, args: Ex[], n: Node): Ex {
    for (let c: UClass | null = ctx.cls, depth = 0; c; c = c.outer, depth++) {
      const m = this.resolveUserMethod(c, name, args, n, true);
      if (m) {
        if (m.isStatic) return { code: `${this.typeRefU(m.owner, n)}.${m.tsName}(${this.userArgs(m, args)})`, type: this.substRet(m, args) };
        return { code: `${this.outerPath(ctx, depth, n, `non-static method ${name}()`)}.${m.tsName}(${this.userArgs(m, args)})`, type: this.substRet(m, args) };
      }
      // API superclass of the hierarchy (every class is an Object, so its methods are found here first)
      let k: UClass | null = c;
      while (k && this.project.superOf(k)) k = this.project.superOf(k);
      const apiSuper = k?.superKey && !k.superKey.startsWith("u:") ? k.superKey : k && k.kind !== "enum" ? "Object" : null;
      if (apiSuper) {
        const am = apiMember(apiSuper, name, false, false);
        if (am && !am.isField)
          return { code: `${this.outerPath(ctx, depth, n, `non-static method ${name}()`)}.${name}(${this.apiArgs(am.owner, name, args)})`, type: this.apiType(am.type, [], n, args) };
        const sm = apiMember(apiSuper, name, true, false);
        if (sm && !sm.isField) return { code: `${this.typeRef(sm.owner, n)}.${name}(${this.apiArgs(sm.owner, name, args)})`, type: this.apiType(sm.type, [], n, args) };
      }
    }
    const si = this.unit.staticImports.get(name);
    const owners = si ? [si.ownerKey] : this.unit.staticWildcards;
    for (const owner of owners) {
      const uc = this.project.classes.get(owner);
      if (uc) {
        const m = this.resolveUserMethod(uc, name, args, n, true);
        if (m && m.isStatic) return { code: `${this.typeRefU(uc, n)}.${m.tsName}(${this.userArgs(m, args)})`, type: this.substRet(m, args) };
      } else {
        const am = apiMember(owner, name, true, false);
        if (am) return this.apiStaticCall(owner, am, name, args, n);
      }
    }
    this.fail(n, `cannot find symbol: method ${name}(${args.map((a) => typeToString(a.type)).join(", ")})`);
  }

  private methodOn(ctx: Ctx, recv: Ex, name: string, args: Ex[], n: Node): Ex {
    const t = recv.type;
    // static call on a type
    if (t.k === "type") {
      const uc = this.project.classes.get(t.key);
      if (uc) {
        if (uc.kind === "enum" && (name === "values" || name === "valueOf"))
          return { code: `${recv.code}.${name}(${args.map((a) => a.code).join(", ")})`, type: name === "values" ? { k: "array", e: { k: "ref", key: uc.key, args: [] } } : { k: "ref", key: uc.key, args: [] } };
        const m = this.resolveUserMethod(uc, name, args, n, true);
        if (!m) this.fail(n, `cannot find symbol: method ${name} in ${uc.simple}`);
        if (!m.isStatic) this.fail(n, `non-static method ${name} cannot be referenced from a static context`);
        return { code: `${this.typeRefU(m.owner, n)}.${m.tsName}(${this.userArgs(m, args)})`, type: this.substRet(m, args) };
      }
      const am = apiMember(t.key, name, true, false);
      if (!am || am.isField) this.fail(n, `${t.key}.${name}() is not supported by the simulated SDK`);
      return this.apiStaticCall(t.key, am, name, args, n);
    }
    if (t.k === "array") {
      if (name === "clone") return { code: `[...${recv.code}]`, type: t };
      if (name === "length") this.fail(n, "arrays use .length, not .length()");
      this.fail(n, `arrays have no method ${name}`);
    }
    // strings
    if (isString(t)) {
      const am = apiMember("String", name, false, false);
      if (!am) this.fail(n, `String.${name}() is not supported`);
      const a = [recv.code, ...args.map((x) => x.code)].join(", ");
      return { code: `__j.S.${name}(${a})`, type: this.apiType(am.type, [], n, args) };
    }
    // boxed numbers
    const p = prim(t);
    if (p && t.k === "ref") {
      switch (name) {
        case "intValue":
          return { code: `__j.d2i(${recv.code})`, type: T.int };
        case "longValue":
          return { code: `__j.d2l(${recv.code})`, type: T.long };
        case "doubleValue":
        case "floatValue":
          return { code: `(${recv.code})`, type: name === "doubleValue" ? T.double : T.float };
        case "booleanValue":
          return { code: `(${recv.code})`, type: T.boolean };
        case "equals":
          return { code: `(${recv.code} === __j.unbox(${args[0]!.code}))`, type: T.boolean };
        case "toString":
          return { code: `__j.str(${recv.code}, ${JSON.stringify(p)})`, type: T.string };
        case "isNaN":
          return { code: `Number.isNaN(${recv.code})`, type: T.boolean };
        case "compareTo":
          return { code: `__j.signum(${recv.code} - ${args[0]!.code})`, type: T.int };
      }
      this.fail(n, `${t.key}.${name}() is not supported`);
    }
    if (t.k === "ref") {
      const uc = this.project.classes.get(t.key);
      if (uc) {
        const m = this.resolveUserMethod(uc, name, args, n, false);
        if (m) {
          const ret = this.substRet(m, args);
          return { code: `${recv.code}.${m.tsName}(${this.userArgs(m, args)})`, type: m.isStatic ? ret : this.substMember(m.ret.k === "tvar" && ret.k !== "unknown" ? ret : m.ret, t, m.owner, m.typeParams) };
        }
        // inherited API method
        let k: UClass | null = uc;
        while (k && this.project.superOf(k)) k = this.project.superOf(k);
        const apiKey = k?.superKey ?? (uc.kind === "enum" ? null : "Object");
        if (uc.kind === "enum") {
          const em = apiMember("DcMotor.RunMode", name, false, false); // any API enum gives the common enum methods
          if (em) return { code: `${recv.code}.${name}(${args.map((a) => a.code).join(", ")})`, type: this.apiType(em.type, [], n, args) };
        }
        if (apiKey) {
          const am = apiMember(apiKey, name, false, false);
          if (am && !am.isField) return { code: `${recv.code}.${name}(${this.apiArgs(am.owner, name, args)})`, type: this.apiType(am.type, [], n, args) };
        }
        this.fail(n, `cannot find symbol: method ${name}(${args.map((a) => typeToString(a.type)).join(", ")}) in ${uc.simple}`);
      }
      const am = apiMember(t.key, name, false, false);
      if (!am || am.isField) this.fail(n, `${typeToString(t)}.${name}() is not supported by the simulated SDK`);
      return { code: `${recv.code}.${name}(${this.apiArgs(am.owner, name, args)})`, type: this.apiType(am.type, t.args, n, args) };
    }
    if (t.k === "tvar" || t.k === "unknown") {
      if (name === "equals") return { code: `__j.eq(${recv.code}, ${args[0]?.code})`, type: T.boolean };
      if (name === "toString") return { code: `__j.objToString(${recv.code})`, type: T.string };
      // static type lost (raw or generic code): an overloaded user method is found by arity at run time
      if (this.project.isOverloaded(name)) return { code: `__j.dcall(${recv.code}, ${JSON.stringify(name)}, [${args.map((a) => a.code).join(", ")}])`, type: T.unknown };
      return { code: `${recv.code}.${name}(${args.map((a) => a.code).join(", ")})`, type: T.unknown };
    }
    this.fail(n, `cannot call ${name}() on ${typeToString(t)}`);
  }

  private apiStaticCall(owner: string, am: { owner: string; type: string }, name: string, args: Ex[], n: Node): Ex {
    // java.lang specials that need typed conversion
    if (owner === "String" && name === "valueOf" && args.length === 1) return { code: `__j.str(${args[0]!.code}, ${JSON.stringify(strTag(args[0]!.type))})`, type: T.string };
    if (owner === "Math" && name === "round") {
      return { code: `__j.round(${args[0]!.code})`, type: prim(args[0]!.type) === "float" ? T.int : T.long };
    }
    if (owner === "Math" && name === "abs" && isIntegral(args[0]!.type)) {
      // int abs wraps: Math.abs(Integer.MIN_VALUE) == Integer.MIN_VALUE
      const t = promote1(args[0]!.type);
      return { code: prim(t) === "int" ? `(Math.abs(${args[0]!.code}) | 0)` : `Math.abs(${args[0]!.code})`, type: t };
    }
    if ((owner === "Integer" || owner === "Long" || owner === "Double" || owner === "Float" || owner === "Boolean") && name === "toString" && args.length === 1) {
      // the argument converts to the wrapper's primitive first: Double.toString(7) is "7.0"
      const tag = owner === "Double" ? "double" : owner === "Float" ? "float" : strTag(args[0]!.type);
      return { code: `__j.str(${args[0]!.code}, ${JSON.stringify(tag)})`, type: T.string };
    }
    if ((owner === "Integer" || owner === "Double") && name === "valueOf") return { code: `(${args[0]!.code})`, type: { k: "ref", key: owner, args: [] } };
    if (owner === "Arrays" && name === "toString" && args.length === 1) {
      const a = args[0]!.type;
      const p = a.k === "array" ? prim(a.e) : null;
      const fmt = p === "double" || p === "float" ? p : a.k === "array" && a.e.k === "ref" ? strTag(a.e).replace(/^Object:?/, "") || null : null;
      return { code: `__j.Arrays.toString(${args[0]!.code}${fmt ? `, ${JSON.stringify(fmt)}` : ""})`, type: T.string };
    }
    return { code: `${this.typeRef(am.owner, n)}.${name}(${this.apiArgs(am.owner, name, args)})`, type: this.apiType(am.type, [], n, args) };
  }

  private apiArgs(owner: string, name: string, args: Ex[]): string {
    if (BOX_ARGS.has(`${owner}.${name}`)) {
      return args
        .map((a) => {
          const p = prim(a.type);
          if (p && p !== "boolean") return `__j.box(${a.code}, ${JSON.stringify(p)})`;
          const tag = strTag(a.type);
          return tag.startsWith("Object:") ? `__j.withTag(${a.code}, ${JSON.stringify(tag)})` : a.code;
        })
        .join(", ");
    }
    // JDK varargs methods given one array of objects: it is the varargs array (int[] stays one element)
    if (VARARGS_API.has(`${owner}.${name}`) && args.length === 1 && args[0]!.type.k === "array" && !prim(args[0]!.type.e)) return `...${args[0]!.code}`;
    return args.map((a) => a.code).join(", ");
  }

  private userArgs(m: UMethod, args: Ex[]): string {
    return args
      .map((a, i) => {
        const p = m.params[Math.min(i, m.params.length - 1)];
        if (!p) return a.code;
        const arrayAsVarargs = p.varargs && i === m.params.length - 1 && args.length === m.params.length && a.type.k === "array";
        const pt = p.varargs && !arrayAsVarargs ? (p.type as any).e : p.type;
        // an array passed for the varargs parameter is the varargs array itself (rest parameter in TS)
        return arrayAsVarargs ? `...${this.coerce(a, pt)}` : this.coerce(a, pt);
      })
      .join(", ");
  }

  /**
   * Type of a member declared in `owner` (with the given method type parameters), seen through a
   * receiver of type `recv`: the owner's type variables are replaced by the receiver's type
   * arguments, following generic superclasses and interfaces (`class Lut extends TreeMap<Double, Double>`).
   */
  private substMember(type: JType, recv: JType, owner: UClass, methodTypeParams: string[]): JType {
    if (!this.hasTypeVars(type)) return type;
    const map = this.bindings(recv, owner);
    if (!map) return type;
    const sub = (t: JType): JType => {
      if (t.k === "tvar") return methodTypeParams.includes(t.n) ? T.unknown : (map.get(t.n) ?? T.unknown);
      if (t.k === "ref" && t.args.length) return { ...t, args: t.args.map(sub) };
      if (t.k === "array") return { k: "array", e: sub(t.e) };
      return t;
    };
    return sub(type);
  }

  private hasTypeVars(t: JType): boolean {
    if (t.k === "tvar") return true;
    if (t.k === "ref") return t.args.some((a) => this.hasTypeVars(a));
    if (t.k === "array") return this.hasTypeVars(t.e);
    return false;
  }

  /** Type-variable bindings of `owner` for a receiver of type `recv` (null if unrelated or raw). */
  private bindings(recv: JType, owner: UClass): Map<string, JType> | null {
    if (recv.k !== "ref") return null;
    const start = this.project.classes.get(recv.key);
    if (!start) return null;
    const seen = new Set<string>();
    const visit = (c: UClass, args: JType[]): Map<string, JType> | null => {
      if (seen.has(c.key)) return null;
      seen.add(c.key);
      const map = new Map<string, JType>();
      c.typeParams.forEach((p, i) => map.set(p, args[i] ?? T.unknown));
      if (c === owner) return map;
      const sub = (t: JType): JType => {
        if (t.k === "tvar") return map.get(t.n) ?? T.unknown;
        if (t.k === "ref" && t.args.length) return { ...t, args: t.args.map(sub) };
        if (t.k === "array") return { k: "array", e: sub(t.e) };
        return t;
      };
      for (const st of this.project.superTypes(c)) {
        const sc = st.k === "ref" ? this.project.classes.get(st.key) : null;
        if (!sc) continue;
        const r = visit(sc, (st as { args: JType[] }).args.map(sub));
        if (r) return r;
      }
      return null;
    };
    return visit(start, recv.args);
  }

  private substRet(m: UMethod, args: Ex[]): JType {
    // <T> T get(Class<T> c): bind T from a class literal argument
    if (m.ret.k === "tvar") {
      for (let i = 0; i < m.params.length; i++) {
        const p = m.params[i]!.type;
        if (p.k === "ref" && p.key === "Class" && p.args[0]?.k === "tvar" && p.args[0].n === (m.ret as any).n && args[i]?.type.k === "classlit")
          return (args[i]!.type as any).of;
      }
      return T.unknown;
    }
    return m.ret;
  }

  /** Finds the user method best matching the arguments, searching superclasses (and outer classes if requested by caller loop). */
  private resolveUserMethod(c: UClass, name: string, args: Ex[], n: Node, _unqualified: boolean): UMethod | null {
    const cands: UMethod[] = [];
    const seen = new Set<string>();
    const visit = (k: UClass) => {
      for (const m of k.methods.get(name) ?? []) {
        const sig = m.tsName;
        if (!seen.has(sig)) {
          seen.add(sig);
          cands.push(m);
        }
      }
      const s = this.project.superOf(k);
      if (s) visit(s);
      for (const i of k.interfaces) {
        const ic = this.project.classes.get(i);
        if (ic) visit(ic);
      }
    };
    visit(c);
    if (cands.length === 0) return null;
    const applicable = cands
      .map((m) => ({ m, score: this.applicability(m, args) }))
      .filter((x) => x.score < Infinity)
      .sort((a, b) => a.score - b.score);
    if (applicable.length === 0)
      this.fail(n, `method ${name} in ${c.simple} cannot be applied to (${args.map((a) => typeToString(a.type)).join(", ")}); expected (${cands[0]!.params.map((p) => typeToString(p.type)).join(", ")})`);
    if (applicable.length > 1 && applicable[0]!.score === applicable[1]!.score && applicable[0]!.m.tsName !== applicable[1]!.m.tsName)
      this.fail(n, `reference to ${name} is ambiguous`);
    return applicable[0]!.m;
  }

  private applicability(m: UMethod, args: Ex[]): number {
    const ps = m.params;
    const varargs = ps.length > 0 && ps[ps.length - 1]!.varargs;
    if (!varargs && ps.length !== args.length) return Infinity;
    if (varargs && args.length < ps.length - 1) return Infinity;
    let score = 0;
    for (let i = 0; i < args.length; i++) {
      let pt = ps[Math.min(i, ps.length - 1)]!.type;
      if (varargs && i >= ps.length - 1 && !(args.length === ps.length && args[i]!.type.k === "array")) pt = (pt as any).e;
      const s = this.convertCost(args[i]!.type, pt);
      if (s === Infinity) return Infinity;
      score += s;
    }
    return score + (varargs ? 10 : 0);
  }

  private convertCost(from: JType, to: JType): number {
    if (from.k === "unknown" || to.k === "unknown" || to.k === "tvar" || from.k === "tvar") return 1;
    const pf = prim(from);
    const pt = prim(to);
    if (pf && pt) {
      if (pf === pt) return from.k === to.k ? 0 : 1;
      if (pf === "boolean" || pt === "boolean") return Infinity;
      // widening: nearer targets are more specific (JLS 15.12.2.5), e.g. char -> int beats char -> double
      return isLossy(from, to) ? Infinity : 2 + 0.1 * (WIDEN_RANK[pt]! - WIDEN_RANK[pf]!);
    }
    if (pf || pt) {
      // boxing to Object / Number etc.
      if (pt === null && to.k === "ref" && (to.key === "Object" || to.key === "Number")) return 3;
      return Infinity;
    }
    if (from.k === "null") return to.k === "ref" || to.k === "array" ? 1 : Infinity;
    if (from.k === "ref" && to.k === "ref") {
      if (from.key === to.key) return 0;
      if (to.key === "Object") return 3;
      return this.isSubtype(from.key, to.key) ? 1 : Infinity;
    }
    if (from.k === "array" && to.k === "array") return this.convertCost(from.e, to.e);
    if (from.k === "classlit" && to.k === "ref" && to.key === "Class") return 0;
    if (to.k === "ref" && to.key === "Object") return 3;
    if (from.k === "array" || to.k === "array") return Infinity;
    // lambdas and method references (unknown functional types)
    return 5;
  }

  private isSubtype(a: string, b: string): boolean {
    if (a === b) return true;
    const uc = this.project.classes.get(a);
    if (uc) {
      if (uc.superKey && this.isSubtype(uc.superKey, b)) return true;
      return uc.interfaces.some((i) => this.isSubtype(i, b));
    }
    return (API[a]?.supers ?? []).some((s) => this.isSubtype(s, b));
  }

  private pickCtor(c: UClass, args: Ex[], n: Node): UMethod | null {
    if (c.ctors.length === 0) {
      if (args.length) this.fail(n, `constructor ${c.simple} cannot be applied to given arguments`);
      return null;
    }
    const applicable = c.ctors
      .map((m) => ({ m, score: this.applicability(m, args) }))
      .filter((x) => x.score < Infinity)
      .sort((a, b) => a.score - b.score);
    if (!applicable.length) this.fail(n, `no constructor of ${c.simple} matches (${args.map((a) => typeToString(a.type)).join(", ")})`);
    return applicable[0]!.m;
  }

  // ------------------------------------------------------------------ creation

  private newObject(ctx: Ctx, n: Node): Ex {
    if (named(n).some((c) => c.type === "class_body")) return this.newAnon(ctx, n);
    const tn = n.childForFieldName("type")!;
    const t = this.project.resolveType(ctx.cls, tn, ctx.typeParams);
    const args = named(n.childForFieldName("arguments")!).map((a) => this.expr(ctx, a));
    if (t.k !== "ref") this.fail(n, `cannot instantiate ${tn.text}`);
    const uc = this.project.classes.get(t.key);
    if (uc) {
      if (uc.isAbstract) this.fail(n, `${uc.simple} is abstract; cannot be instantiated`);
      if (uc.kind === "enum") this.fail(n, "enum types may not be instantiated");
      const k = this.pickCtor(uc, args, n);
      const ctor = `${k ? k.tsName : "$ctor"}(${k ? this.userArgs(k, args) : ""})`;
      if (!uc.isStatic && uc.kind === "class") {
        // inner class: the enclosing instance is the nearest enclosing `this` of the outer class
        for (let c: UClass | null = ctx.cls, depth = 0; c; c = c.outer, depth++)
          if (this.isSameOrSub(c, uc.outer!))
            return { code: `(__j.setOuter(${this.outerPath(ctx, depth, n, `non-static class ${uc.simple}`)}), new ${this.typeRefU(uc, n)}()).${ctor}`, type: t };
        this.fail(n, `an enclosing instance of ${uc.outer!.simple} is required to create ${uc.simple}`);
      }
      return { code: `new ${this.typeRefU(uc, n)}().${ctor}`, type: t };
    }
    const api = API[t.key];
    if (!api?.constructible) this.fail(n, `new ${t.key}(...) is not supported by the simulated SDK`);
    return { code: `new ${this.typeRef(t.key, n)}(${args.map((a) => a.code).join(", ")})`, type: t };
  }

  /**
   * `new T(args) { body }`: the class is emitted inline as a class expression, so it closes over
   * the locals it uses (Java requires them effectively final) and is created with its enclosing
   * instance like any inner class.
   */
  private newAnon(ctx: Ctx, n: Node): Ex {
    const c = [...this.project.classes.values()].find((x) => x.anon && x.anon.id === n.id && x.unit === this.unit);
    if (!c) this.fail(n, "internal error: anonymous class was not declared");
    const tn = n.childForFieldName("type")!;
    const t = this.project.resolveType(ctx.cls, tn, ctx.typeParams);
    const args = named(n.childForFieldName("arguments")!).map((a) => this.expr(ctx, a));
    // captured locals, minus names the anonymous class's own members shadow
    const shadowed = new Set<string>();
    for (let k: UClass | null = c; k; k = this.project.superOf(k)) for (const f of k.fields.keys()) shadowed.add(f);
    this.anonCaptured.set(
      c,
      ctx.scopes.map((m) => new Map([...m].filter(([name]) => !shadowed.has(name)))),
    );
    let ctorArgs = "";
    if (args.length) {
      const sup = this.project.superOf(c);
      if (!sup) this.fail(n, `anonymous ${c.interfaces.length ? "interface implementations" : "subclasses of " + tn.text} cannot take constructor arguments here`);
      const k = this.pickCtor(sup, args, n);
      this.anonSuperCtor.set(c, k);
      if (k) ctorArgs = this.userArgs(k, args);
    } else this.anonSuperCtor.set(c, null);
    const saved = this.out;
    const sub = new Out();
    this.out = sub;
    try {
      this.emitClass(c);
    } finally {
      this.out = saved;
    }
    let cls = sub.lines.join("\n");
    const withDefaults = this.allInterfaces(c)
      .map((k) => this.project.classes.get(k))
      .filter((u): u is UClass => !!u && u.hasDefaults);
    cls = withDefaults.length ? `__j.withDefaults(${cls}, [${withDefaults.map((u) => this.typeRefU(u, n)).join(", ")}])` : `(${cls})`;
    const create = `new (${cls})().$ctor(${ctorArgs})`;
    if (c.isStatic) return { code: create, type: t };
    return { code: `(__j.setOuter(${this.outerPath(ctx, 0, n, "this")}), ${create})`, type: t };
  }

  private newArray(ctx: Ctx, n: Node): Ex {
    const tn = n.childForFieldName("type")!;
    let elem = this.project.resolveType(ctx.cls, tn, ctx.typeParams);
    const dimsExpr = named(n).filter((c) => c.type === "dimensions_expr");
    const extraDims = named(n).filter((c) => c.type === "dimensions").reduce((s, d) => s + d.text.split("[").length - 1, 0);
    const value = n.childForFieldName("value");
    let type: JType = elem;
    for (let i = 0; i < dimsExpr.length + extraDims; i++) type = { k: "array", e: type };
    if (value) return this.arrayInit(ctx, value, type);
    const sizes = dimsExpr.map((d) => this.expr(ctx, named(d)[0]!).code);
    const fill = extraDims > 0 ? "null" : defaultValue(elem);
    return { code: `__j.newArray(${fill}, ${sizes.join(", ")}${extraDims > 0 ? ", undefined" : ""})`, type };
  }

  private arrayInit(ctx: Ctx, n: Node, type: JType): Ex {
    const et = type.k === "array" ? type.e : T.unknown;
    const items = named(n).map((c) => (c.type === "array_initializer" ? this.arrayInit(ctx, c, et) : this.expr(ctx, c)));
    for (let i = 0; i < items.length; i++) this.checkAssign(items[i]!, et, named(n)[i]!);
    return { code: `[${items.map((x) => this.coerce(x, et)).join(", ")}]`, type: type.k === "array" ? type : { k: "array", e: items[0]?.type ?? T.unknown } };
  }

  /**
   * A lambda. Without a target type it is a plain arrow function; once the target functional
   * interface is known (see coerce), its parameters take that interface's types and it is wrapped
   * in an object implementing the interface (so default methods and method calls work).
   */
  private lambda(ctx: Ctx, n: Node): Ex {
    const scopes = ctx.scopes.map((m) => new Map(m));
    const emitFor = (sam: Sam | null): string => {
      const lctx: Ctx = { ...ctx, scopes: scopes.map((m) => new Map(m)) };
      return this.lambdaCode(lctx, n, sam);
    };
    return {
      code: emitFor(null),
      type: T.unknown,
      retarget: (to) => {
        const sam = this.samOf(to);
        const fn = emitFor(sam);
        return sam ? `__j.lam(${sam.proto}, ${JSON.stringify(sam.name)}, ${fn})` : fn;
      },
    };
  }

  private lambdaCode(ctx: Ctx, n: Node, sam: Sam | null): string {
    const ps = n.childForFieldName("parameters")!;
    this.push(ctx);
    const ptype = (i: number, count: number) => (sam?.params && sam.params.length === count ? sam.params[i]! : T.unknown);
    let names: string[];
    if (ps.type === "identifier") names = [this.declareLocal(ctx, ps.text, ptype(0, 1), ps)];
    else {
      const list = named(ps);
      names = list.map((p, i) => {
        if (p.type === "identifier") return this.declareLocal(ctx, p.text, ptype(i, list.length), p);
        const t = this.project.resolveType(ctx.cls, p.childForFieldName("type")!, ctx.typeParams);
        return this.declareLocal(ctx, p.childForFieldName("name")!.text, t, p);
      });
    }
    const body = n.childForFieldName("body")!;
    const ret = sam?.ret ?? T.unknown;
    let code: string;
    if (body.type === "block") {
      const saved = this.out;
      const sub = new Out();
      this.out = sub;
      const savedMethod = ctx.method;
      ctx.method = { name: "<lambda>", tsName: "", params: [], ret, isStatic: ctx.isStatic, isAbstract: false, node: n, owner: ctx.cls, typeParams: [] };
      this.emitBlockBody(ctx, body);
      ctx.method = savedMethod;
      this.out = saved;
      code = `(${names.join(", ")}) => {\n${sub.lines.map((l) => "  " + l).join("\n")}\n}`;
    } else {
      const e = this.expr(ctx, body);
      if (ret.k !== "void" && ret.k !== "unknown") this.checkAssign(e, ret, body);
      code = `(${names.join(", ")}) => ${ret.k === "void" || ret.k === "unknown" ? e.code : this.coerce(e, ret)}`;
    }
    this.pop(ctx);
    return `(${code})`;
  }

  /**
   * A method reference (JLS 15.13): `this::m`, `expr::m` (receiver evaluated once), `Type::m`
   * (a static method, or an instance method whose receiver is the first argument), `Type::new`.
   * Overloads are chosen by the arity of the target functional interface when it is known.
   */
  private methodRef(ctx: Ctx, n: Node): Ex {
    const kids = named(n);
    const target = kids[0]!;
    const isNew = n.children.some((c) => c?.type === "new");
    const name = isNew ? "new" : kids.at(-1)!.text;
    if (target.type === "super") this.fail(n, "super::method references are not supported");
    // the receiver: `this`, a type, or a value
    let recv: Ex | null = null;
    let typeKey: string | null = null;
    if (target.type !== "this") {
      const asType = target.type === "identifier" || target.type === "type_identifier" || target.type === "scoped_identifier" || target.type === "scoped_type_identifier" || target.type === "generic_type"
        ? this.typeOfRefTarget(ctx, target)
        : null;
      if (asType) typeKey = asType;
      else recv = this.expr(ctx, target);
    }
    const build = (ptypes: JType[] | null): string => {
      const arity = ptypes ? ptypes.length : null;
      if (isNew) return this.ctorRef(typeKey, arity, n);
      if (target.type === "this") {
        const m = this.pickRef(this.refCandidates(ctx.cls, name).filter((x) => !x.isStatic), ptypes, n, name);
        if (ctx.isStatic) this.fail(n, "this cannot be referenced from a static context");
        return `((...a: any[]) => (this as any).${m ? m.tsName : name}(...a))`;
      }
      if (typeKey) {
        const uc = this.project.classes.get(typeKey);
        if (uc) {
          const all = this.refCandidates(uc, name);
          const statics = all.filter((x) => x.isStatic && (arity === null || this.arityOk(x, arity)));
          const insts = all.filter((x) => !x.isStatic && (arity === null || this.arityOk(x, arity - 1)));
          if (statics.length && insts.length) this.fail(n, `reference to ${name} is ambiguous (static and instance methods match)`);
          if (statics.length) {
            const m = this.pickRef(statics, ptypes, n, name)!;
            return `((...a: any[]) => ${this.typeRefU(m.owner, n)}.${m.tsName}(...a))`;
          }
          if (insts.length) return `((x: any, ...a: any[]) => __j.nn(x, ${JSON.stringify(name)}).${this.pickRef(insts, ptypes ? ptypes.slice(1) : null, n, name)!.tsName}(...a))`;
          if (!all.length) {
            // an API method inherited by a user class
            if (apiMember(typeKey, name, false) || this.apiInheritedMember(uc, name)) return `((x: any, ...a: any[]) => __j.nn(x, ${JSON.stringify(name)}).${name}(...a))`;
            this.fail(n, `cannot find symbol: method ${name} in ${uc.simple}`);
          }
          this.fail(n, `no method ${name} in ${uc.simple} matches the functional interface`);
        }
        const sm = apiMember(typeKey, name, true, false);
        const im = apiMember(typeKey, name, false, false);
        if (sm && !sm.isField)
          return `((...a: any[]) => ${this.typeRef(sm.owner, n)}.${name}(...a))`;
        if (im && !im.isField) return `((x: any, ...a: any[]) => __j.vcall(x, ${JSON.stringify(name)}, a))`;
        this.fail(n, `${typeKey}::${name} is not supported by the simulated SDK`);
      }
      // bound receiver: evaluated once, when the reference is created
      const r = recv!;
      let ts = name;
      if (r.type.k === "ref") {
        const uc = this.project.classes.get(r.type.key);
        if (uc) {
          const m = this.pickRef(this.refCandidates(uc, name).filter((x) => !x.isStatic), ptypes, n, name);
          if (m) ts = m.tsName;
        }
      }
      return `((r: any) => (...a: any[]) => __j.vcall(r, ${JSON.stringify(ts)}, a))(${r.code})`;
    };
    return {
      // without a target type an overloaded name can't be resolved: only built (and checked) if used so
      get code() {
        return build(null);
      },
      type: T.unknown,
      retarget: (to) => {
        const sam = this.samOf(to);
        const fn = build(sam ? this.samParamTypes(sam, to) : null);
        return sam ? `__j.lam(${sam.proto}, ${JSON.stringify(sam.name)}, ${fn})` : fn;
      },
    };
  }

  /** The type a method reference names before `::`, or null when it is a value. */
  private typeOfRefTarget(ctx: Ctx, target: Node): string | null {
    if (target.type === "identifier" && this.findLocal(ctx, target.text)) return null;
    if (target.type === "identifier" && this.lookupField(ctx, target.text, target)) return null;
    const tn = target.type === "generic_type" ? named(target)[0]! : target;
    const t = tn.type === "identifier" || tn.type === "type_identifier"
      ? this.project.lookupTypeName(ctx.cls, this.unit, tn.text, ctx.typeParams)
      : this.project.resolveType(ctx.cls, tn, ctx.typeParams);
    return t && t.k === "ref" ? t.key : null;
  }

  private refCandidates(c: UClass, name: string): UMethod[] {
    const out: UMethod[] = [];
    const seen = new Set<string>();
    const visit = (k: UClass) => {
      for (const m of k.methods.get(name) ?? []) {
        if (!seen.has(m.tsName)) {
          seen.add(m.tsName);
          out.push(m);
        }
      }
      const s = this.project.superOf(k);
      if (s) visit(s);
      for (const i of k.interfaces) {
        const ic = this.project.classes.get(i);
        if (ic) visit(ic);
      }
    };
    visit(c);
    return out;
  }

  private arityOk(m: UMethod, arity: number): boolean {
    const ps = m.params;
    if (ps.length && ps[ps.length - 1]!.varargs) return arity >= ps.length - 1;
    return ps.length === arity;
  }

  /** The overload a method reference names, given the functional interface's parameter types (when known). */
  private pickRef(cands: UMethod[], ptypes: JType[] | null, n: Node, name: string): UMethod | null {
    if (ptypes === null) {
      if (new Set(cands.map((m) => m.tsName)).size > 1) this.fail(n, `reference to ${name} is ambiguous; use a lambda`);
      return cands[0] ?? null;
    }
    const args: Ex[] = ptypes.map((t) => ({ code: "", type: t }));
    const ranked = cands
      .map((m) => ({ m, score: this.applicability(m, args) }))
      .filter((x) => x.score < Infinity)
      .sort((a, b) => a.score - b.score);
    if (ranked.length === 0) return cands.length ? this.fail(n, `no method ${name} matches this method reference`) : null;
    if (ranked.length > 1 && ranked[0]!.score === ranked[1]!.score && ranked[0]!.m.tsName !== ranked[1]!.m.tsName)
      this.fail(n, `reference to ${name} is ambiguous; use a lambda`);
    return ranked[0]!.m;
  }

  private apiInheritedMember(c: UClass, name: string): boolean {
    for (let k: UClass | null = c; k; k = this.project.superOf(k)) {
      if (k.superKey && !k.superKey.startsWith("u:") && apiMember(k.superKey, name, false)) return true;
      for (const i of k.interfaces) if (!i.startsWith("u:") && apiMember(i, name, false)) return true;
    }
    return apiMember("Object", name, false) !== null;
  }

  private ctorRef(typeKey: string | null, arity: number | null, n: Node): string {
    if (!typeKey) this.fail(n, "array constructor references are not supported");
    const uc = this.project.classes.get(typeKey);
    if (uc) {
      if (uc.isAbstract) this.fail(n, `${uc.simple} is abstract; cannot be instantiated`);
      if (!uc.isStatic && uc.kind === "class") this.fail(n, `constructor references to inner class ${uc.simple} are not supported`);
      if (uc.ctors.length === 0) return `((): any => new ${this.typeRefU(uc, n)}().$ctor())`;
      const ok = arity === null ? uc.ctors : uc.ctors.filter((k) => this.arityOk(k, arity));
      if (ok.length !== 1) this.fail(n, `reference to ${uc.simple}::new is ambiguous; use a lambda`);
      return `((...a: any[]): any => new ${this.typeRefU(uc, n)}().${ok[0]!.tsName}(...a))`;
    }
    const api = API[typeKey];
    if (!api?.constructible) this.fail(n, `new ${typeKey}(...) is not supported by the simulated SDK`);
    return `((...a: any[]): any => new ${this.typeRef(typeKey, n)}(...a))`;
  }

  /** Parameter types of a functional interface's method (unknown where generic and unbound). */
  private samParamTypes(sam: Sam, t: JType): JType[] | null {
    if (sam.params) return sam.params;
    if (t.k !== "ref") return null;
    const api = API[t.key];
    if (api?.sam === undefined) return null;
    if (api.sam === "") return [];
    return api.sam.split(",").map((s) => {
      const i = api.typeParams?.indexOf(s) ?? -1;
      if (i >= 0) return t.args[i] ?? T.unknown;
      return parseApiType(s, []);
    });
  }

  // ------------------------------------------------------------------ operators

  private binary(ctx: Ctx, n: Node): Ex {
    const op = n.childForFieldName("operator")!.type;
    const a = this.expr(ctx, n.childForFieldName("left")!);
    const b = this.expr(ctx, n.childForFieldName("right")!);
    switch (op) {
      case "+":
        if (isString(a.type) || isString(b.type)) return { code: `${this.strPart(a)} + ${this.strPart(b)}`, type: T.string };
      // fallthrough
      case "-":
      case "*":
      case "/":
      case "%": {
        if (!isNumeric(a.type) || !isNumeric(b.type)) {
          if (a.type.k === "unknown" || b.type.k === "unknown") return { code: `${a.code} ${op} ${b.code}`, type: T.unknown };
          this.fail(n, `bad operand types for ${op}: ${typeToString(a.type)}, ${typeToString(b.type)}`);
        }
        const t = promote(a.type, b.type);
        const p = prim(t);
        if (p === "int") {
          if (op === "/") return { code: `__j.idiv(${a.code}, ${b.code})`, type: t };
          if (op === "%") return { code: `__j.imod(${a.code}, ${b.code})`, type: t };
          if (op === "*") return { code: `Math.imul(${a.code}, ${b.code})`, type: t };
          return { code: `((${a.code} ${op} ${b.code}) | 0)`, type: t };
        }
        if (p === "long") {
          if (op === "/") return { code: `__j.ldiv(${a.code}, ${b.code})`, type: t };
          if (op === "%") return { code: `__j.imod(${a.code}, ${b.code})`, type: t };
        }
        return { code: `${a.code} ${op} ${b.code}`, type: t };
      }
      case "==":
      case "!=":
        return { code: `${a.code} ${op}= ${b.code}`, type: T.boolean };
      case "<":
      case ">":
      case "<=":
      case ">=":
        return { code: `${a.code} ${op} ${b.code}`, type: T.boolean };
      case "&&":
      case "||":
        return { code: `${a.code} ${op} ${b.code}`, type: T.boolean };
      case "&":
      case "|":
      case "^":
        if (isBoolean(a.type) && isBoolean(b.type)) return { code: `__j.${op === "&" ? "band" : op === "|" ? "bor" : "bxor"}(${a.code}, ${b.code})`, type: T.boolean };
        if (prim(a.type) === "long" || prim(b.type) === "long") this.fail(n, "bitwise operators on long are not supported");
        return { code: `(${a.code} ${op} ${b.code})`, type: T.int };
      case "<<":
      case ">>":
      case ">>>":
        if (prim(a.type) === "long") this.fail(n, "shifts on long are not supported");
        return { code: `(${a.code} ${op} ${b.code})`, type: T.int };
      case "instanceof":
        this.fail(n, "unexpected instanceof");
      default:
        this.fail(n, `unsupported operator ${op}`);
    }
  }

  private strPart(e: Ex): string {
    if (isString(e.type)) return e.code;
    const p = prim(e.type);
    if (p === "int" || p === "long" || p === "short" || p === "byte" || p === "boolean") return `(${e.code})`;
    return `__j.str(${e.code}, ${JSON.stringify(strTag(e.type))})`;
  }

  private unary(ctx: Ctx, n: Node): Ex {
    const op = n.childForFieldName("operator")!.type;
    const a = this.expr(ctx, n.childForFieldName("operand")!);
    switch (op) {
      case "!":
        return { code: `!${a.code}`, type: T.boolean };
      case "-":
        return { code: prim(promote1(a.type)) === "int" ? `(-${a.code} | 0)` : `-${a.code}`, type: promote1(a.type) };
      case "+":
        return { code: `+${a.code}`, type: promote1(a.type) };
      case "~":
        return { code: `~${a.code}`, type: promote1(a.type) };
    }
    this.fail(n, `unsupported unary operator ${op}`);
  }

  private updateExpr(ctx: Ctx, n: Node): Ex {
    const operand = named(n)[0]!;
    const a = this.lvalue(ctx, operand);
    const isPrefix = n.child(0)!.type === "++" || n.child(0)!.type === "--";
    const op = isPrefix ? n.child(0)!.type : n.child(1)!.type;
    return { code: isPrefix ? `${op}${a.code}` : `${a.code}${op}`, type: a.type };
  }

  private lvalue(ctx: Ctx, n: Node): Ex {
    const e = this.expr(ctx, n);
    if (!["identifier", "field_access", "array_access", "scoped_identifier", "parenthesized_expression"].includes(n.type)) this.fail(n, "not an assignable expression");
    if (n.type === "identifier") {
      const f = this.lookupFieldDecl(ctx, n.text);
      if (f && f.isFinal && ctx.method?.name !== "<init>" && !ctx.init) this.fail(n, `cannot assign a value to final variable ${n.text}`);
    }
    return e;
  }

  private lookupFieldDecl(ctx: Ctx, name: string): UField | null {
    if (this.findLocal(ctx, name)) return null;
    for (let k: UClass | null = ctx.cls; k; k = this.project.superOf(k)) {
      const f = k.fields.get(name);
      if (f) return f;
    }
    return null;
  }

  private assign(ctx: Ctx, n: Node): Ex {
    const op = n.childForFieldName("operator")!.type;
    const lhs = this.lvalue(ctx, n.childForFieldName("left")!);
    const rhsNode = n.childForFieldName("right")!;
    const rhs = rhsNode.type === "array_initializer" ? this.arrayInit(ctx, rhsNode, lhs.type) : this.expr(ctx, rhsNode);
    if (op === "=") {
      this.checkAssign(rhs, lhs.type, rhsNode);
      return { code: `${lhs.code} = ${this.coerce(rhs, lhs.type)}`, type: lhs.type };
    }
    const bop = op.slice(0, -1);
    if (bop === "+" && isString(lhs.type)) return { code: `${lhs.code} += ${this.strPart(rhs)}`, type: lhs.type };
    const lp = prim(lhs.type);
    if (lp === "int" || lp === "short" || lp === "byte" || lp === "char" || lp === "long") {
      // compound assignment includes an implicit narrowing cast: x op= y  ==  x = (T)(x op y)
      const t = promote(lhs.type, rhs.type);
      let v: string;
      if (prim(t) === "double" || prim(t) === "float") v = `${lhs.code} ${bop} ${rhs.code}`;
      else if (bop === "/") v = prim(t) === "long" ? `__j.ldiv(${lhs.code}, ${rhs.code})` : `__j.idiv(${lhs.code}, ${rhs.code})`;
      else if (bop === "%") v = `__j.imod(${lhs.code}, ${rhs.code})`;
      else if (bop === "*" && prim(t) === "int") v = `Math.imul(${lhs.code}, ${rhs.code})`;
      else v = `(${lhs.code} ${bop} ${rhs.code})`;
      const conv = lp === "long" ? (prim(t) === "long" ? v : `__j.d2l(${v})`) : prim(t) === "int" || prim(t) === "long" ? narrowInt(v, lp) : narrowInt(`__j.d2i(${v})`, lp);
      return { code: `${lhs.code} = ${conv}`, type: lhs.type };
    }
    if (lp === "boolean" && (bop === "&" || bop === "|" || bop === "^"))
      return { code: `${lhs.code} = __j.${bop === "&" ? "band" : bop === "|" ? "bor" : "bxor"}(${lhs.code}, ${rhs.code})`, type: lhs.type };
    return { code: `${lhs.code} ${op} ${rhs.code}`, type: lhs.type };
  }

  private castExpr(ctx: Ctx, n: Node): Ex {
    const t = this.project.resolveType(ctx.cls, n.childForFieldName("type")!, ctx.typeParams);
    const v = this.expr(ctx, n.childForFieldName("value")!);
    const to = prim(t);
    if (to && t.k === "prim") {
      const from = prim(v.type);
      if (to === "boolean") return { code: v.code, type: t };
      const fromFloat = from === "double" || from === "float" || from === null;
      switch (to) {
        case "int":
          return { code: fromFloat ? `__j.d2i(${v.code})` : from === "long" ? `__j.l2i(${v.code})` : `(${v.code})`, type: t };
        case "long":
          return { code: fromFloat ? `__j.d2l(${v.code})` : `(${v.code})`, type: t };
        case "short":
          return { code: `__j.i2s(${fromFloat ? `__j.d2i(${v.code})` : v.code})`, type: t };
        case "byte":
          return { code: `__j.i2b(${fromFloat ? `__j.d2i(${v.code})` : v.code})`, type: t };
        case "char":
          return { code: `__j.i2c(${fromFloat ? `__j.d2i(${v.code})` : v.code})`, type: t };
        case "float":
          return { code: `Math.fround(${v.code})`, type: t };
        case "double":
          return { code: `(${v.code})`, type: t };
      }
    }
    if (t.k === "ref") {
      if (prim(t)) return { code: `(${v.code})`, type: t }; // (Integer) x etc.
      const uc = this.project.classes.get(t.key);
      if (uc && uc.kind === "interface") return { code: v.code, type: t };
      if (uc) return { code: `__j.cast(${v.code}, ${this.typeRefU(uc, n)}, ${JSON.stringify(uc.simple)})`, type: t };
      return { code: `__j.cast(${v.code}, ${this.typeRef(t.key, n)}, ${JSON.stringify(t.key)})`, type: t };
    }
    return { code: v.code, type: t };
  }

  // ------------------------------------------------------------------ conversions

  /** Assignment conversion (int -> double needs nothing; char literal to String etc.). */
  private coerce(e: Ex, to: JType): string {
    if (e.retarget) return e.retarget(to);
    return e.code;
  }

  /** The functional-interface method of a type, if it is a functional interface. */
  private samOf(t: JType): Sam | null {
    if (t.k !== "ref") return null;
    const uc = this.project.classes.get(t.key);
    if (uc) {
      if (uc.kind !== "interface") return null;
      const abstract = new Map<string, UMethod>();
      const visit = (k: UClass) => {
        for (const ms of k.methods.values()) for (const m of ms) if (m.isAbstract && !m.isStatic && !abstract.has(m.name)) abstract.set(m.name, m);
        for (const i of k.interfaces) {
          const ic = this.project.classes.get(i);
          if (ic) visit(ic);
        }
      };
      visit(uc);
      if (abstract.size !== 1) return null;
      const m = [...abstract.values()][0]!;
      return { proto: this.typeRefU(uc, uc.node), name: m.tsName, params: m.params.map((p) => (p.type.k === "tvar" ? T.unknown : p.type)), ret: m.ret.k === "tvar" ? T.unknown : m.ret };
    }
    const api = API[t.key];
    if (!api || api.kind !== "interface") return null;
    const ms = parseMembers(api.members).filter((m) => !m.isField);
    if (ms.length !== 1) return null;
    return { proto: "null", name: ms[0]!.name, params: null, ret: this.apiType(ms[0]!.type, t.args, null as unknown as Node) };
  }

  private checkAssign(e: Ex, to: JType, n: Node): void {
    if (e.type.k === "unknown" || to.k === "unknown") return;
    // integer constants may be assigned to narrower integral types (byte b = 1)
    if (isLossy(e.type, to)) {
      const isConst = /^-?\d+$/.test(e.code) && (prim(to) === "char" || prim(to) === "short" || prim(to) === "byte");
      if (!isConst) this.fail(n, `incompatible types: possible lossy conversion from ${typeToString(e.type)} to ${typeToString(to)}`);
    }
    if (isBoolean(to) && isNumeric(e.type)) this.fail(n, `incompatible types: ${typeToString(e.type)} cannot be converted to boolean`);
    if (isNumeric(to) && e.type.k === "prim" && e.type.n === "boolean") this.fail(n, `incompatible types: boolean cannot be converted to ${typeToString(to)}`);
    if (isNumeric(to) && to.k === "prim" && isString(e.type)) this.fail(n, `incompatible types: String cannot be converted to ${typeToString(to)}`);
  }

  private elementType(t: JType): JType {
    if (t.k === "array") return t.e;
    if (t.k === "ref" && t.args.length) return t.args[0]!;
    return T.unknown;
  }

  // ------------------------------------------------------------------ type references

  /** TS expression naming a type (and records the import). */
  typeRef(key: string, n: Node): string {
    if (key.startsWith("u:")) {
      const uc = this.project.classes.get(key);
      if (!uc) this.fail(n, `unknown class ${key.slice(2)}`);
      return this.typeRefU(uc, n);
    }
    const api = API[key];
    if (!api) this.fail(n, `unknown SDK type ${key}`);
    const name = api.exportName ?? key;
    if (api.module === "rt") return `__j.${name}`;
    this.sdkImports.add(name.split(".")[0]!);
    return name;
  }

  private typeRefU(uc: UClass, _n: Node): string {
    let top = uc;
    while (top.outer) top = top.outer;
    if (top.unit !== this.unit) this.userImports.set(uc.tsName, top.unit.path);
    return uc.tsName;
  }

  private staticConsts: string[] = [];

  /** Java type -> TS annotation (documentation for readers; Bun does not type-check). */
  tsType(t: JType): string {
    switch (t.k) {
      case "prim":
        return t.n === "boolean" ? "boolean" : "number";
      case "array":
        return `${this.tsType(t.e)}[]`;
      case "void":
        return "void";
      case "ref": {
        if (prim(t)) return prim(t) === "boolean" ? "boolean" : "number";
        if (t.key === "String") return "string";
        return "any";
      }
      default:
        return "any";
    }
  }

  /** Parses a manifest type string. `recvArgs` binds class type parameters; `args` binds $class0 etc. */
  private apiType(s: string, recvArgs: JType[], n: Node, args: Ex[] = []): JType {
    if (s === "$class0") {
      const a = args[0]?.type;
      return a?.k === "classlit" ? a.of : T.unknown;
    }
    if (s === "$numeric0") return args[0] ? promote1(args[0].type) : T.unknown;
    if (s === "$arg0") return args[0]?.type ?? T.unknown;
    if (s === "$numeric01") return args.length >= 2 ? promote(args[0]!.type, args[1]!.type) : T.unknown;
    if (s === "$round0") return prim(args[0]?.type ?? T.unknown) === "float" ? T.int : T.long;
    // toArray(T[] a) returns T[]; toArray() returns Object[]
    if (s === "$toArray") return args[0]?.type ?? parseApiType("Object[]", recvArgs, n);
    if (s === "$listRemove") return args[0] && isIntegral(args[0].type) ? (recvArgs[0] ?? T.unknown) : T.boolean;
    return parseApiType(s, recvArgs, n);
  }
}

/** JDK static methods whose only parameter is varargs (T...). */
const VARARGS_API = new Set(["Arrays.asList", "List.of", "Objects.hash"]);

const WIDEN_RANK: Record<string, number> = { byte: 0, short: 1, char: 1, int: 2, long: 3, float: 4, double: 5 };
const PRIMS = new Set(["int", "long", "short", "byte", "char", "float", "double", "boolean"]);
const TYPE_VARS = ["E", "T", "K", "V", "R"];

export function parseApiType(s: string, recvArgs: JType[], _n?: Node): JType {
  s = s.trim();
  if (s.endsWith("[]")) return { k: "array", e: parseApiType(s.slice(0, -2), recvArgs) };
  if (s === "void") return T.void;
  if (PRIMS.has(s)) return { k: "prim", n: s as any };
  const lt = s.indexOf("<");
  if (lt > 0) {
    const base = s.slice(0, lt);
    const inner = s.slice(lt + 1, -1);
    return { k: "ref", key: base, args: splitTop(inner).map((x) => parseApiType(x, recvArgs)) };
  }
  if (TYPE_VARS.includes(s)) {
    // map by position of the type variable in common containers
    const idx = s === "V" || s === "R" ? 1 : 0;
    return recvArgs[idx] ?? T.unknown;
  }
  if (API[s]) return { k: "ref", key: s, args: [] };
  return T.unknown;
}

function splitTop(s: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = "";
  for (const ch of s) {
    if (ch === "<") depth++;
    if (ch === ">") depth--;
    if (ch === "," && depth === 0) {
      out.push(cur);
      cur = "";
    } else cur += ch;
  }
  if (cur.trim()) out.push(cur);
  return out;
}

function narrowInt(v: string, p: string): string {
  if (p === "short") return `__j.i2s(${v})`;
  if (p === "byte") return `__j.i2b(${v})`;
  if (p === "char") return `__j.i2c(${v})`;
  return `(${v} | 0)`;
}

function defaultValue(t: JType): string {
  if (t.k === "prim") return t.n === "boolean" ? "false" : "0";
  return "null";
}

function safeName(n: string): string {
  return RESERVED.has(n) ? `${n}$` : n;
}

function rel(from: string, to: string): string {
  let r = relative(dirname(from), to);
  if (!r.startsWith(".")) r = "./" + r;
  return r;
}

function intLiteral(text: string): Ex {
  let t = text.replace(/_/g, "");
  let type = T.int;
  if (/[lL]$/.test(t)) {
    type = T.long;
    t = t.slice(0, -1);
  }
  let v: number;
  if (/^0[xX]/.test(t)) v = Number.parseInt(t.slice(2), 16);
  else if (/^0[bB]/.test(t)) v = Number.parseInt(t.slice(2), 2);
  else if (/^0\d+$/.test(t)) v = Number.parseInt(t.slice(1), 8);
  else v = Number(t);
  // hex int literals above 0x7fffffff are negative ints in Java
  if (type === T.int && v > 0x7fffffff && /^0[xXbB0]/.test(t)) v = v | 0;
  return { code: String(v), type };
}

function decodeEscape(s: string, i: number): [string, number] {
  const c = s[i + 1]!;
  switch (c) {
    case "n":
      return ["\n", 2];
    case "t":
      return ["\t", 2];
    case "r":
      return ["\r", 2];
    case "b":
      return ["\b", 2];
    case "f":
      return ["\f", 2];
    case "s":
      return [" ", 2];
    case "0":
    case "1":
    case "2":
    case "3":
    case "4":
    case "5":
    case "6":
    case "7": {
      const m = /^[0-7]{1,3}/.exec(s.slice(i + 1))![0];
      return [String.fromCharCode(Number.parseInt(m, 8)), 1 + m.length];
    }
    case "u": {
      let j = i + 1;
      while (s[j] === "u") j++;
      return [String.fromCharCode(Number.parseInt(s.slice(j, j + 4), 16)), j + 4 - i];
    }
    default:
      return [c, 2];
  }
}

export function decodeJavaString(n: Node): string {
  const raw = n.text.slice(1, -1);
  let out = "";
  for (let i = 0; i < raw.length; ) {
    if (raw[i] === "\\") {
      const [ch, len] = decodeEscape(raw, i);
      out += ch;
      i += len;
    } else out += raw[i++];
  }
  return out;
}

export function decodeJavaChar(text: string): number {
  const raw = text.slice(1, -1);
  if (raw[0] === "\\") return decodeEscape(raw, 0)[0].charCodeAt(0);
  return raw.charCodeAt(0);
}
