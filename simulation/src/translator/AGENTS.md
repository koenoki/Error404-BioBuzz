# AGENTS.md — `src/translator/`: Java → TypeScript

Turns the team's Java OpModes (and every TeamCode / variant / library class they reach) into
TypeScript modules that run on the simulated SDK. No JVM is involved anywhere.

## Files

| File | Responsibility |
|---|---|
| `translate.ts` | Entry point `translate({ roots, entry, outDir })`. Builds the project, emits one `.ts` per Java file (mirroring packages) + a `.lines.json` sidecar (TS line → Java line), and a `$load_<Entry>.ts` loader that imports every unit in a safe order and re-exports the entry class. All-or-nothing: any error → `ok: false`, nothing is meant to run. `mapStack()` rewrites a JS stack trace to Java file:line. `SDK_MODULE`/`RT_MODULE` are the import targets. |
| `parser.ts` | Loads tree-sitter-java (WASM) once per process; `parseJava`, node helpers. |
| `model.ts` | `JavaProject`: finds the Java sources the entry needs (by imports / same package across `roots`, searched in order), parses them, builds the symbol table (`UClass`, `UField`, `UMethod`, nested types, static imports). `TranslationError` (`file:line:col: error: msg`). `apiMember`/`apiNested` look names up in the SDK manifest. |
| `types.ts` | The static Java type model (`JType`: prim/ref/array/tvar/…), numeric promotion, lossy-conversion checks, erasure. Refs are keyed by API manifest key (`"DcMotor.RunMode"`) or `"u:"` + user class key. |
| `emit.ts` | `UnitEmitter`: the bulk (~2k lines). Statement/expression translation with static types: integer division and overflow, casts, string concatenation/conversion of doubles, overload resolution, boxing for `Object`/varargs (`BOX_ARGS`), enums, inner/anonymous classes, lambdas and method references, switch, labelled break/continue, exceptions. Inserts `$loop()` in loop bodies (CPU cost + runaway-loop stop). Every SDK member access is checked against `src/sdk/api.ts`. |
| `runtime.ts` | Imported by translated code as `__j`: Java semantics JS lacks — `idiv`/`imod`/`d2i`/`l2i`/`i2b`…, `dstr`/`fstr` (Java `Double.toString`), `str`/`format` (`String.format`), boxed numbers, `JEnum`, collections (`ArrayList`, `HashMap`, iterators…), Java exception classes, `SimSignal` (simulator control-flow signals that robot code's `catch` must not swallow). Pure: nothing here touches the simulator. |

## How translated code looks

- Ordinary synchronous TS classes. Constructors become `$ctor(...)` methods (Java overloads); the
  runner does `new Ctor()` → `$ctor?.()` → `$attach()` → `runOpMode()` (see `src/sim/run.ts`).
- `@Autonomous`/`@TeleOp` metadata is exposed as `Ctor.__opmode` (`kind`, `name`, `group`, `disabled`).
- Static fields persist for the life of the module; batch workers import a fresh copy per match
  (`src/batch/worker.ts`) so statics reset like a new OpMode run.

## Not supported (translation errors by design)

try-with-resources, local classes, switch expressions / `yield`, text blocks, `instanceof`
patterns, enum constants with bodies, `super::m`, array constructor refs, bitwise ops and shifts on
`long`, Java streams (Pedro sources are patched to avoid them in `src/libs/pedro.ts`), and any
SDK/JDK member not in the manifest. Search `this.fail(` in `emit.ts` for the full list.

## Changing the translator

1. Add a case to `tests/java/equiv/*.java` (a `LinearOpMode` that prints via `System.out`) with the
   exact JVM output in the trailing `/* EXPECT ... */` block — expected output is derived from the
   JLS/JDK docs, not from running a JVM. Error cases go in `tests/translator-errors.test.ts`.
2. Implement in `emit.ts` (and `runtime.ts` if it needs a helper; import as `__j.<name>`).
3. `bun test tests/translator-equivalence.test.ts tests/translator-errors.test.ts`, then
   `bun sim check` to confirm every TeamCode auto still translates.

Translator source is part of the generated-code cache key (`translatorHash` in `src/sim/run.ts`)
and of `simVersion()`, so edits re-translate everything and mark scores out of date.
