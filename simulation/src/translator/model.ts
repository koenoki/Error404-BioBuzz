/**
 * Project model: finds the Java sources an OpMode needs, parses them, and builds the symbol
 * table (user classes with fields, methods, constructors, nested types) that the emitter uses.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { API, API_BY_FQN, classesInPackage, parseMembers } from "../sdk/api.ts";
import { fieldAll, firstError, named, parseJava, type Node, type Tree } from "./parser.ts";
import { T, type JType, erasure } from "./types.ts";

export class TranslationError extends Error {
  constructor(
    message: string,
    readonly file: string,
    readonly line: number,
    readonly col: number,
  ) {
    super(message);
  }
  format(): string {
    return `${this.file}:${this.line}:${this.col}: error: ${this.message}`;
  }
}

export function errAt(unit: Unit, n: Node, msg: string): TranslationError {
  return new TranslationError(msg, unit.path, n.startPosition.row + 1, n.startPosition.column + 1);
}

export interface UField {
  name: string;
  tsName: string;
  type: JType;
  isStatic: boolean;
  isFinal: boolean;
  decl: Node; // variable_declarator
  typeNode: Node;
  owner: UClass;
}

export interface UParam {
  name: string;
  type: JType;
  varargs: boolean;
}

export interface UMethod {
  name: string;
  tsName: string;
  params: UParam[];
  ret: JType;
  isStatic: boolean;
  isAbstract: boolean;
  node: Node;
  owner: UClass;
  typeParams: string[];
}

export interface UClass {
  /** Unique key: FQN with `$` before nested names. */
  key: string;
  simple: string;
  tsName: string;
  kind: "class" | "interface" | "enum";
  node: Node;
  unit: Unit;
  outer: UClass | null;
  isStatic: boolean;
  isAbstract: boolean;
  /** Superclass type key (API key or "u:" user key), null for none. */
  superKey: string | null;
  superNode: Node | null;
  interfaces: string[];
  fields: Map<string, UField>;
  methods: Map<string, UMethod[]>;
  ctors: UMethod[];
  nested: Map<string, UClass>;
  enumConstants: string[];
  typeParams: string[];
  annotations: Map<string, Node>;
  /** Instance initializer blocks, in source order (run after super() in every constructor). */
  instanceInits: Node[];
  /** Interface methods with bodies (default methods). */
  hasDefaults: boolean;
  /** Anonymous classes: the `new T(...) { ... }` expression that declares it. */
  anon?: Node;
  /** Anonymous classes declared in this class's code (not in its nested classes). */
  anons: UClass[];
}

/** The class_body node of a class, enum, interface or anonymous class. */
export function classBody(c: UClass): Node {
  return c.node.childForFieldName("body") ?? named(c.node).find((x) => x.type === "class_body")!;
}

export interface StaticImport {
  ownerKey: string;
  member: string;
}

export interface Unit {
  path: string;
  text: string;
  tree: Tree;
  pkg: string;
  /** simple name -> type key */
  imports: Map<string, string>;
  staticImports: Map<string, StaticImport>;
  /** wildcard static imports (owner keys) */
  staticWildcards: string[];
  classes: UClass[];
}

/** Source roots, searched in order (variant roots first so they override TeamCode). */
export class JavaProject {
  readonly units = new Map<string, Unit>(); // by path
  readonly classes = new Map<string, UClass>(); // by key
  readonly errors: TranslationError[] = [];
  /** method names declared with more than one signature anywhere in the project */
  private overloaded = new Set<string>();

  constructor(readonly roots: string[]) {}

  /** Path of the file defining top-level class `fqn`, or null. */
  findSource(fqn: string): string | null {
    const rel = fqn.replace(/\./g, "/") + ".java";
    for (const r of this.roots) {
      const p = join(r, rel);
      if (existsSync(p)) return p;
    }
    return null;
  }

  /** Loads the entry class and everything it references, transitively. */
  async load(entryFqn: string): Promise<UClass> {
    const path = this.findSource(entryFqn);
    if (!path) throw new TranslationError(`cannot find source for ${entryFqn} in ${this.roots.join(", ")}`, entryFqn, 0, 0);
    const queue = [path];
    while (queue.length) {
      const p = queue.shift()!;
      if (this.units.has(p)) continue;
      const unit = await this.parseUnit(p);
      for (const dep of this.dependencies(unit)) if (!this.units.has(dep)) queue.push(dep);
    }
    for (const unit of this.units.values()) this.resolveSupers(unit);
    for (const unit of this.units.values()) for (const c of allClasses(unit.classes)) this.collectMembers(c);
    for (const unit of this.units.values()) for (const c of allClasses(unit.classes)) this.renameHiddenFields(c);
    this.computeOverloads();
    const entry = this.classes.get("u:" + entryFqn);
    if (!entry) throw new TranslationError(`class ${entryFqn} not found`, path, 0, 0);
    return entry;
  }

  private async parseUnit(path: string): Promise<Unit> {
    const text = readFileSync(path, "utf8");
    const tree = await parseJava(text);
    const unit: Unit = { path, text, tree, pkg: "", imports: new Map(), staticImports: new Map(), staticWildcards: [], classes: [] };
    this.units.set(path, unit);
    const err = firstError(tree.rootNode);
    if (err) {
      this.errors.push(errAt(unit, err, `Java syntax error near '${err.text.slice(0, 40)}'`));
    }
    for (const n of named(tree.rootNode)) {
      if (n.type === "package_declaration") unit.pkg = named(n).find((c) => c.type !== "annotation" && c.type !== "marker_annotation")!.text;
    }
    for (const n of named(tree.rootNode)) {
      if (n.type === "class_declaration" || n.type === "interface_declaration" || n.type === "enum_declaration") {
        unit.classes.push(this.declareClass(unit, n, null));
      } else if (n.type === "record_declaration" || n.type === "annotation_type_declaration") {
        this.errors.push(errAt(unit, n, `${n.type.replace("_declaration", "")} declarations are not supported`));
      }
    }
    // imports after classes are declared so same-file names win
    for (const n of named(tree.rootNode)) if (n.type === "import_declaration") this.addImport(unit, n);
    return unit;
  }

  private declareClass(unit: Unit, n: Node, outer: UClass | null): UClass {
    const simple = n.childForFieldName("name")!.text;
    const key = outer ? `${outer.key}$${simple}` : `u:${unit.pkg ? unit.pkg + "." : ""}${simple}`;
    const mods = modifiers(n);
    const kind = n.type === "interface_declaration" ? "interface" : n.type === "enum_declaration" ? "enum" : "class";
    const c: UClass = {
      key,
      simple,
      tsName: outer ? `${outer.tsName}$${simple}` : simple,
      kind,
      node: n,
      unit,
      outer,
      isStatic: !outer || mods.has("static") || kind !== "class" || outer.kind === "interface",
      isAbstract: mods.has("abstract") || kind === "interface",
      superKey: null,
      superNode: null,
      interfaces: [],
      fields: new Map(),
      methods: new Map(),
      ctors: [],
      nested: new Map(),
      enumConstants: [],
      typeParams: [],
      annotations: annotations(n),
      instanceInits: [],
      hasDefaults: false,
      anons: [],
    };
    const tps = n.childForFieldName("type_parameters");
    if (tps) for (const tp of named(tps)) c.typeParams.push(named(tp)[0]!.text);
    this.classes.set(key, c);
    const body = n.childForFieldName("body")!;
    for (const m of named(body)) {
      if (m.type === "class_declaration" || m.type === "interface_declaration" || m.type === "enum_declaration") {
        c.nested.set(m.childForFieldName("name")!.text, this.declareClass(unit, m, c));
      } else if (m.type === "enum_body_declarations") {
        for (const mm of named(m))
          if (mm.type === "class_declaration" || mm.type === "interface_declaration" || mm.type === "enum_declaration")
            c.nested.set(mm.childForFieldName("name")!.text, this.declareClass(unit, mm, c));
      }
    }
    this.declareAnons(unit, c, body);
    return c;
  }

  /**
   * Anonymous classes (`new T(...) { ... }`) in a class body, numbered like javac ($1, $2, ...).
   * Each becomes an inner class of the class whose code contains it; it has an enclosing instance
   * unless it appears in a static context.
   */
  private declareAnons(unit: Unit, owner: UClass, body: Node): void {
    const MEMBER = new Set(["method_declaration", "constructor_declaration", "field_declaration", "constant_declaration", "static_initializer", "block"]);
    const walk = (n: Node, member: Node | null, typeParams: string[]) => {
      for (const ch of named(n)) {
        if (ch.type === "class_declaration" || ch.type === "interface_declaration" || ch.type === "enum_declaration") continue;
        if (ch.type === "enum_body_declarations") {
          walk(ch, null, []);
          continue;
        }
        let m = member;
        let tps = typeParams;
        if (member === null && MEMBER.has(ch.type)) {
          m = ch;
          if (ch.type === "method_declaration" || ch.type === "constructor_declaration") tps = typeParamsOf(ch);
        }
        if (ch.type === "object_creation_expression" && named(ch).some((x) => x.type === "class_body")) {
          // arguments may hold anonymous classes too; the body belongs to the new class
          for (const a of named(ch)) if (a.type !== "class_body") walk(a, m, tps);
          this.declareAnon(unit, owner, ch, m, tps);
          continue;
        }
        walk(ch, m, tps);
      }
    };
    walk(body, null, []);
  }

  private declareAnon(unit: Unit, owner: UClass, n: Node, member: Node | null, typeParams: string[]): void {
    const mods = member ? modifiers(member) : new Set<string>();
    const inInterface = owner.kind === "interface";
    const isStatic =
      !member ||
      member.type === "static_initializer" ||
      member.type === "constant_declaration" ||
      mods.has("static") ||
      (inInterface && !(member.type === "method_declaration" && mods.has("default")));
    const index = owner.anons.length + 1;
    const c: UClass = {
      key: owner.key + "$" + index,
      simple: "$" + index,
      tsName: owner.tsName + "$" + index,
      kind: "class",
      node: n,
      unit,
      outer: owner,
      isStatic,
      isAbstract: false,
      superKey: null,
      superNode: null,
      interfaces: [],
      fields: new Map(),
      methods: new Map(),
      ctors: [],
      nested: new Map(),
      enumConstants: [],
      typeParams: [...typeParams],
      annotations: new Map(),
      instanceInits: [],
      hasDefaults: false,
      anon: n,
      anons: [],
    };
    owner.anons.push(c);
    this.classes.set(c.key, c);
    const body = classBody(c);
    for (const m of named(body))
      if (m.type === "class_declaration" || m.type === "interface_declaration" || m.type === "enum_declaration")
        this.errors.push(errAt(unit, m, "classes declared inside an anonymous class are not supported"));
    this.declareAnons(unit, c, body);
  }

  private addImport(unit: Unit, n: Node): void {
    const isStatic = n.children.some((c) => c?.type === "static");
    const wildcard = n.children.some((c) => c?.type === "asterisk");
    const nameNode = named(n).find((c) => c.type === "scoped_identifier" || c.type === "identifier")!;
    const fqn = nameNode.text;
    if (isStatic) {
      if (wildcard) {
        const owner = this.typeKeyForFqn(fqn);
        if (!owner) return void this.errors.push(errAt(unit, n, `unsupported import: static ${fqn}.*`));
        unit.staticWildcards.push(owner);
        return;
      }
      const dot = fqn.lastIndexOf(".");
      const owner = this.typeKeyForFqn(fqn.slice(0, dot));
      if (!owner) return void this.errors.push(errAt(unit, n, `unsupported import: static ${fqn}`));
      unit.staticImports.set(fqn.slice(dot + 1), { ownerKey: owner, member: fqn.slice(dot + 1) });
      return;
    }
    if (wildcard) {
      const names = classesInPackage(fqn);
      if (names.length === 0 && !this.isUserPackage(fqn)) return void this.errors.push(errAt(unit, n, `unsupported import: ${fqn}.*`));
      for (const s of names) if (!unit.imports.has(s)) unit.imports.set(s, s);
      return;
    }
    const key = this.typeKeyForFqn(fqn);
    if (!key) return void this.errors.push(errAt(unit, n, `unsupported import: ${fqn} (not part of the simulated SDK and not found in the project)`));
    unit.imports.set(fqn.slice(fqn.lastIndexOf(".") + 1), key);
  }

  private isUserPackage(pkg: string): boolean {
    return this.roots.some((r) => existsSync(join(r, pkg.replace(/\./g, "/"))));
  }

  /** Type key for a fully qualified (possibly nested, dotted) Java type name. */
  typeKeyForFqn(fqn: string): string | null {
    const api = API_BY_FQN.get(fqn);
    if (api) return api[0];
    // user class: find the longest prefix that is a source file, rest are nested names
    const parts = fqn.split(".");
    for (let i = parts.length; i > 0; i--) {
      const top = parts.slice(0, i).join(".");
      const exists = this.classes.has("u:" + top) || this.findSource(top) !== null;
      if (exists) return "u:" + top + (i < parts.length ? "$" + parts.slice(i).join("$") : "");
    }
    return null;
  }

  /** Source files of user classes a unit refers to. */
  private dependencies(unit: Unit): string[] {
    const out = new Set<string>();
    const addKey = (key: string) => {
      if (!key.startsWith("u:")) return;
      const top = key.slice(2).split("$")[0]!;
      const p = this.findSource(top);
      if (p) out.add(p);
    };
    for (const k of unit.imports.values()) addKey(k);
    for (const s of unit.staticImports.values()) addKey(s.ownerKey);
    for (const k of unit.staticWildcards) addKey(k);
    // same-package classes referenced by simple name
    const seen = new Set<string>();
    const walk = (n: Node) => {
      if (n.type === "type_identifier" || n.type === "identifier") {
        const t = n.text;
        if (!seen.has(t) && /^[A-Z]/.test(t)) {
          seen.add(t);
          if (!unit.imports.has(t) && !unit.classes.some((c) => c.simple === t)) {
            const p = this.findSource((unit.pkg ? unit.pkg + "." : "") + t);
            if (p) out.add(p);
          }
        }
      }
      for (let i = 0; i < n.namedChildCount; i++) walk(n.namedChild(i)!);
    };
    walk(unit.tree.rootNode);
    out.delete(unit.path);
    return [...out];
  }

  private resolveSupers(unit: Unit): void {
    for (const c of allClasses(unit.classes)) {
      if (c.anon) {
        const tn = c.anon.childForFieldName("type")!;
        const t = this.resolveType(c.outer, tn, c.typeParams, unit);
        if (t.k !== "ref") {
          this.errors.push(errAt(unit, tn, `cannot resolve type ${tn.text}`));
          continue;
        }
        const uc = this.classes.get(t.key);
        const isIface = uc ? uc.kind === "interface" : API[t.key]?.kind === "interface";
        if (isIface) c.interfaces.push(t.key);
        else {
          c.superKey = t.key;
          c.superNode = tn;
          if (uc?.kind === "enum") this.errors.push(errAt(unit, tn, "enum types may not be instantiated"));
          else if (!uc && !API[t.key]?.extensible) this.errors.push(errAt(unit, tn, `extending ${t.key} is not supported in the simulator`));
        }
        continue;
      }
      const sc = c.node.childForFieldName("superclass");
      if (sc) {
        const tn = named(sc)[0]!;
        const t = this.resolveType(c, tn, []);
        if (t.k === "ref") {
          c.superKey = t.key;
          c.superNode = tn;
          if (!t.key.startsWith("u:") && !API[t.key]?.extensible) {
            this.errors.push(errAt(unit, tn, `extending ${t.key} is not supported in the simulator`));
          }
        } else this.errors.push(errAt(unit, tn, `cannot resolve superclass ${tn.text}`));
      }
      const ifs = c.node.childForFieldName("interfaces") ?? named(c.node).find((x) => x.type === "super_interfaces" || x.type === "extends_interfaces");
      if (ifs) {
        const list = named(ifs).find((x) => x.type === "type_list") ?? ifs;
        for (const tn of named(list)) {
          const t = this.resolveType(c, tn, []);
          if (t.k === "ref") c.interfaces.push(t.key);
          else this.errors.push(errAt(unit, tn, `cannot resolve interface ${tn.text}`));
        }
      }
    }
  }

  private collectMembers(c: UClass): void {
    const unit = c.unit;
    const body = classBody(c);
    let members = named(body);
    if (c.kind === "enum") {
      for (const m of members) if (m.type === "enum_constant") c.enumConstants.push(m.childForFieldName("name")!.text);
      const decls = members.find((m) => m.type === "enum_body_declarations");
      members = decls ? named(decls) : [];
    }
    for (const m of members) {
      switch (m.type) {
        case "field_declaration":
        case "constant_declaration": {
          const mods = modifiers(m);
          const typeNode = m.childForFieldName("type")!;
          for (const d of fieldAll(m, "declarator")) {
            const name = d.childForFieldName("name")!.text;
            let type = this.resolveType(c, typeNode, []);
            if (d.childForFieldName("dimensions")) type = { k: "array", e: type };
            c.fields.set(name, {
              name,
              tsName: name,
              type,
              isStatic: mods.has("static") || c.kind === "interface",
              isFinal: mods.has("final") || c.kind === "interface",
              decl: d,
              typeNode,
              owner: c,
            });
          }
          break;
        }
        case "method_declaration": {
          const mods = modifiers(m);
          const typeParams = typeParamsOf(m);
          const name = m.childForFieldName("name")!.text;
          const method: UMethod = {
            name,
            tsName: name,
            params: this.params(c, m, typeParams),
            ret: this.resolveType(c, m.childForFieldName("type")!, typeParams),
            isStatic: mods.has("static"),
            isAbstract: mods.has("abstract") || (c.kind === "interface" && !m.childForFieldName("body")),
            node: m,
            owner: c,
            typeParams,
          };
          if (c.kind === "interface" && m.childForFieldName("body") && !method.isStatic) c.hasDefaults = true;
          if (!c.methods.has(name)) c.methods.set(name, []);
          c.methods.get(name)!.push(method);
          break;
        }
        case "constructor_declaration": {
          c.ctors.push({
            name: "<init>",
            tsName: "$ctor",
            params: this.params(c, m, []),
            ret: T.void,
            isStatic: false,
            isAbstract: false,
            node: m,
            owner: c,
            typeParams: [],
          });
          break;
        }
        case "class_declaration":
        case "interface_declaration":
        case "enum_declaration":
        case "static_initializer":
        case "line_comment":
        case "block_comment":
        case ";":
          break;
        case "block":
          c.instanceInits.push(m);
          break;
        default:
          if (m.type !== "comment") this.errors.push(errAt(unit, m, `unsupported class member: ${m.type}`));
      }
    }
    // field names that clash with method names are renamed (TypeScript can't have both)
    for (const f of c.fields.values()) if (c.methods.has(f.name)) f.tsName = f.name + "$f";
  }

  /**
   * A field with the name of a superclass field hides it: Java keeps both, TypeScript would share
   * one property, so the hiding field gets its own name.
   */
  private renameHiddenFields(c: UClass): void {
    for (const f of c.fields.values()) {
      if (f.isStatic) continue;
      for (let s = this.superOf(c); s; s = this.superOf(s)) {
        const sf = s.fields.get(f.name);
        if (sf && !sf.isStatic) {
          f.tsName = f.tsName + "$" + c.tsName;
          break;
        }
      }
    }
  }

  private params(c: UClass, m: Node, typeParams: string[]): UParam[] {
    const ps = m.childForFieldName("parameters");
    if (!ps) return [];
    const out: UParam[] = [];
    for (const p of named(ps)) {
      if (p.type === "formal_parameter") {
        let type = this.resolveType(c, p.childForFieldName("type")!, typeParams);
        if (p.childForFieldName("dimensions")) type = { k: "array", e: type };
        out.push({ name: p.childForFieldName("name")!.text, type, varargs: false });
      } else if (p.type === "spread_parameter") {
        const tn = named(p).find((x) => x.type !== "modifiers" && x.type !== "variable_declarator")!;
        const decl = named(p).find((x) => x.type === "variable_declarator")!;
        out.push({ name: decl.childForFieldName("name")!.text, type: { k: "array", e: this.resolveType(c, tn, typeParams) }, varargs: true });
      } else if (p.type === "receiver_parameter") {
        /* ignore */
      }
    }
    return out;
  }

  /**
   * Methods named the same with different signatures anywhere get signature-mangled TS names,
   * except in classes that inherit that name from an SDK class (init, loop, start...): those
   * keep the plain name so they override the SDK method, and may have only one signature.
   */
  private computeOverloads(): void {
    const sigs = new Map<string, Set<string>>();
    const sig = (m: UMethod) => m.params.map((p) => erasure(p.type)).join(",");
    for (const c of this.classes.values()) {
      for (const [name, ms] of c.methods) {
        if (!sigs.has(name)) sigs.set(name, new Set());
        for (const m of ms) sigs.get(name)!.add(sig(m));
      }
    }
    for (const [name, s] of sigs) if (s.size > 1) this.overloaded.add(name);
    for (const c of this.classes.values()) {
      for (const ms of c.methods.values()) {
        for (const m of ms) {
          if (!this.overloaded.has(m.name)) continue;
          if (this.apiHasMethod(c, m.name)) {
            // signatures of this name within c's own user-class hierarchy
            const local = new Set<string>();
            for (let k: UClass | undefined = c; k; k = k.superKey?.startsWith("u:") ? this.classes.get(k.superKey) : undefined)
              for (const x of k.methods.get(m.name) ?? []) local.add(sig(x));
            if (local.size > 1) this.errors.push(errAt(c.unit, m.node, `overloading ${m.name}, which the SDK base class also defines, is not supported`));
            continue;
          }
          m.tsName = `${m.name}$${m.params.map((p) => erasure(p.type)).join("$") || "0"}`;
        }
      }
      if (c.ctors.length > 1) for (const k of c.ctors) k.tsName = `$ctor$${k.params.map((p) => erasure(p.type)).join("$") || "0"}`;
    }
  }

  /** Was a method name declared with more than one signature anywhere in the project (mangled names)? */
  isOverloaded(name: string): boolean {
    return this.overloaded.has(name);
  }

  /** Direct supertypes of a user class with their type arguments (superclass first, then interfaces). */
  superTypes(c: UClass): JType[] {
    const memo = this.superTypeMemo.get(c.key);
    if (memo) return memo;
    const out: JType[] = [];
    const errs = this.errors.length;
    if (c.anon) {
      out.push(this.resolveType(c.outer, c.anon.childForFieldName("type")!, c.typeParams, c.unit));
    } else {
      const sc = c.node.childForFieldName("superclass");
      if (sc) out.push(this.resolveType(c, named(sc)[0]!, []));
      const ifs = c.node.childForFieldName("interfaces") ?? named(c.node).find((x) => x.type === "super_interfaces" || x.type === "extends_interfaces");
      if (ifs) for (const tn of named(named(ifs).find((x) => x.type === "type_list") ?? ifs)) out.push(this.resolveType(c, tn, []));
    }
    this.errors.length = errs; // already reported when the class was declared
    this.superTypeMemo.set(c.key, out);
    return out;
  }
  private superTypeMemo = new Map<string, JType[]>();

  /**
   * Does an API supertype of c (a superclass or an interface, anywhere up the hierarchy) declare a
   * method with this name? Such methods keep their Java name, since API code calls them by it.
   */
  apiHasMethod(c: UClass, name: string): boolean {
    const seen = new Set<string>();
    const visit = (key: string | null): boolean => {
      if (!key || seen.has(key)) return false;
      seen.add(key);
      if (!key.startsWith("u:")) {
        if (apiMember(key, name, false) !== null) return true;
        return (API[key]?.supers ?? []).some((s) => visit(s));
      }
      const u = this.classes.get(key);
      if (!u) return false;
      return visit(u.superKey) || u.interfaces.some((i) => visit(i));
    };
    return visit(c.key);
  }

  // ------------------------------------------------------------------------------- name lookup

  /** Resolves a simple type name visible from class c. */
  lookupTypeName(c: UClass | null, unit: Unit, name: string, typeParams: string[]): JType | null {
    if (typeParams.includes(name)) return { k: "tvar", n: name };
    for (let o = c; o; o = o.outer) {
      if (o.typeParams.includes(name)) return { k: "tvar", n: name };
      if (o.simple === name) return { k: "ref", key: o.key, args: [] };
      const n = o.nested.get(name);
      if (n) return { k: "ref", key: n.key, args: [] };
      // nested types inherited from user superclasses
      for (let s = this.superOf(o); s; s = this.superOf(s)) {
        const sn = s.nested.get(name);
        if (sn) return { k: "ref", key: sn.key, args: [] };
      }
    }
    for (const top of unit.classes) if (top.simple === name) return { k: "ref", key: top.key, args: [] };
    const imp = unit.imports.get(name);
    if (imp) return { k: "ref", key: imp, args: [] };
    // same package
    const samePkg = (unit.pkg ? unit.pkg + "." : "") + name;
    if (this.classes.has("u:" + samePkg) || this.findSource(samePkg)) return { k: "ref", key: "u:" + samePkg, args: [] };
    // java.lang
    const lang = API_BY_FQN.get("java.lang." + name);
    if (lang) return { k: "ref", key: lang[0], args: [] };
    return null;
  }

  superOf(c: UClass): UClass | null {
    return c.superKey?.startsWith("u:") ? (this.classes.get(c.superKey) ?? null) : null;
  }

  resolveType(c: UClass | null, n: Node, typeParams: string[], unit: Unit = c!.unit): JType {
    switch (n.type) {
      case "integral_type":
      case "floating_point_type":
        return { k: "prim", n: n.text as any };
      case "boolean_type":
        return T.boolean;
      case "void_type":
        return T.void;
      case "type_identifier":
      case "identifier": {
        if (n.text === "var") return T.unknown;
        const t = this.lookupTypeName(c, unit, n.text, typeParams);
        if (!t) {
          this.errors.push(errAt(unit, n, `cannot resolve type ${n.text}`));
          return T.unknown;
        }
        return t;
      }
      case "scoped_type_identifier":
      case "scoped_identifier": {
        // Outer.Inner or a fully qualified name
        const parts = n.text.split(".").map((s) => s.trim());
        const first = this.lookupTypeName(c, unit, parts[0]!, typeParams);
        if (first && first.k === "ref") {
          const t = this.nestedType(first.key, parts.slice(1));
          if (t) return t;
        }
        const k = this.typeKeyForFqn(parts.join("."));
        if (k) return { k: "ref", key: k, args: [] };
        this.errors.push(errAt(unit, n, `cannot resolve type ${n.text}`));
        return T.unknown;
      }
      case "generic_type": {
        const base = this.resolveType(c, named(n)[0]!, typeParams, unit);
        const argsNode = named(n).find((x) => x.type === "type_arguments");
        const args = argsNode ? named(argsNode).map((a) => (a.type === "wildcard" ? T.object : this.resolveType(c, a, typeParams, unit))) : [];
        return base.k === "ref" ? { ...base, args } : base;
      }
      case "array_type": {
        let t = this.resolveType(c, n.childForFieldName("element")!, typeParams, unit);
        const dims = n.childForFieldName("dimensions")!.text.split("[").length - 1;
        for (let i = 0; i < dims; i++) t = { k: "array", e: t };
        return t;
      }
      case "annotated_type":
        return this.resolveType(c, named(n).at(-1)!, typeParams, unit);
      default:
        this.errors.push(errAt(unit, n, `unsupported type syntax: ${n.type}`));
        return T.unknown;
    }
  }

  /** Resolves Outer.A.B from an outer type key. */
  nestedType(key: string, rest: string[]): JType | null {
    let k = key;
    for (const part of rest) {
      if (k.startsWith("u:")) {
        const uc = this.classes.get(k);
        let found: UClass | undefined = uc?.nested.get(part);
        for (let s = uc ? this.superOf(uc) : null; !found && s; s = this.superOf(s)) found = s.nested.get(part);
        if (!found) {
          // the class may not be loaded yet (only declared); derive the key
          if (!uc) k = `${k}$${part}`;
          else return null;
        } else k = found.key;
      } else {
        const nk = apiNested(k, part);
        if (!nk) return null;
        k = nk;
      }
    }
    return { k: "ref", key: k, args: [] };
  }
}

/** Nested API type `part` of API type `key`, searching supertypes (DcMotor.Direction). */
export function apiNested(key: string, part: string): string | null {
  const direct = `${key}.${part}`;
  if (API[direct]) return direct;
  for (const s of API[key]?.supers ?? []) {
    const r = apiNested(s, part);
    if (r) return r;
  }
  return null;
}

/** Member lookup in the API manifest, searching supertypes. Returns the declaring key and member. */
export function apiMember(key: string, name: string, isStatic: boolean, fieldOnly?: boolean): { owner: string; type: string; isField: boolean } | null {
  const c = API[key];
  if (!c) return null;
  for (const m of parseMembers(isStatic ? c.statics : c.members)) {
    if (m.name === name && (fieldOnly === undefined || m.isField === fieldOnly)) return { owner: key, type: m.type, isField: m.isField };
  }
  if (isStatic && c.kind === "enum" && c.constants?.split(/\s+/).includes(name) && fieldOnly !== false) return { owner: key, type: key, isField: true };
  if (isStatic && c.kind === "enum" && (name === "values" || name === "valueOf") && fieldOnly !== true) return { owner: key, type: name === "values" ? key + "[]" : key, isField: false };
  if (!isStatic && c.kind === "enum" && ["name", "ordinal", "toString", "equals", "compareTo"].includes(name) && fieldOnly !== true)
    return { owner: key, type: name === "name" || name === "toString" ? "String" : name === "equals" ? "boolean" : "int", isField: false };
  for (const s of c.supers ?? []) {
    const r = apiMember(s, name, isStatic, fieldOnly);
    if (r) return r;
  }
  if (!isStatic && key !== "Object" && c.module !== undefined) {
    // everything is an Object
  }
  if (!isStatic && ["equals", "hashCode", "toString", "getClass"].includes(name) && fieldOnly !== true)
    return apiMember("Object", name, false, false);
  return null;
}

export function allClasses(cs: Iterable<UClass>): UClass[] {
  const out: UClass[] = [];
  const rec = (c: UClass) => {
    out.push(c);
    for (const n of c.nested.values()) rec(n);
    for (const a of c.anons) rec(a);
  };
  for (const c of cs) rec(c);
  return out;
}

export function modifiers(n: Node): Set<string> {
  const s = new Set<string>();
  const m = named(n).find((c) => c.type === "modifiers");
  if (m) for (let i = 0; i < m.childCount; i++) s.add(m.child(i)!.type === "marker_annotation" || m.child(i)!.type === "annotation" ? "@" : m.child(i)!.text);
  return s;
}

export function annotations(n: Node): Map<string, Node> {
  const out = new Map<string, Node>();
  const m = named(n).find((c) => c.type === "modifiers");
  if (m) for (const a of named(m)) if (a.type === "annotation" || a.type === "marker_annotation") out.set(a.childForFieldName("name")!.text.split(".").pop()!, a);
  return out;
}

function typeParamsOf(m: Node): string[] {
  const tps = m.childForFieldName("type_parameters");
  return tps ? named(tps).map((tp) => named(tp)[0]!.text) : [];
}
