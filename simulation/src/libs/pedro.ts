/**
 * Pedro Pathing for the simulator (requirement R-C5).
 *
 * The robot code builds against `com.pedropathing:core` and `com.pedropathing:revhub` (see
 * build.dependencies.gradle). The simulator translates the same library from its published
 * sources: the sources jars of the pinned version are downloaded from Maven Central once,
 * checked against the SHA-256 digests below, unpacked under simulation/libs/pedro/<version>/, and
 * given a few small source patches for Java features the translator does not support (streams).
 * The translator then treats them as extra source roots next to TeamCode.
 *
 * Every patch must match the source exactly once, so a version bump that changes patched code
 * fails loudly instead of silently translating something else. To move to a new version: change
 * VERSION and the digests (Maven publishes them next to each jar as .sha256), then fix any patch
 * that no longer applies.
 *
 * Pedro Pathing is BSD-3-Clause licensed (Copyright (c) 2026 Pedro Pathing); the license headers
 * stay in the files.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { unzip } from "./unzip.ts";

export const PEDRO_VERSION = "3.0.0";

const ARTIFACTS: { name: string; sha256: string }[] = [
  { name: "core", sha256: "a313d5661f8dbad5f696d58cfbbc458325f2a3115658e346fedc3b100ad35ab4" },
  { name: "revhub", sha256: "7145f0bb6e3aa4cb3b3b23bbe68c1527c39cb57d56d120cbcb461595d48e55b7" },
];

const MAVEN = "https://repo1.maven.org/maven2/com/pedropathing";

export const PEDRO_DIR = resolve(import.meta.dir, "../../libs/pedro", PEDRO_VERSION);

interface Patch {
  file: string;
  find: string;
  replace: string;
  why: string;
}

const STREAMS = "streams are not supported by the translator; same result with a loop";

export const PATCHES: Patch[] = [
  {
    file: "core/com/pedropathing/paths/TValue.java",
    find: `            StackTraceElement[] trace = exception.getStackTrace();
            exception.setStackTrace(Arrays.copyOfRange(trace, 1, trace.length));
`,
    replace: "",
    why: "stack-trace editing only changes how the error is printed",
  },
  {
    file: "core/com/pedropathing/math/Vector.java",
    find: "double[] result = Arrays.stream(elements).map(e -> e * scalar).toArray();",
    replace: "double[] result = new double[elements.length];\n        for (int i = 0; i < elements.length; i++) result[i] = elements[i] * scalar;",
    why: STREAMS,
  },
  {
    file: "core/com/pedropathing/math/Vector.java",
    find: "double[] result = Arrays.stream(elements).map(e -> e / scalar).toArray();",
    replace: "double[] result = new double[elements.length];\n        for (int i = 0; i < elements.length; i++) result[i] = elements[i] / scalar;",
    why: STREAMS,
  },
  {
    file: "core/com/pedropathing/paths/Piecewise.java",
    find: "totalLength = items.stream().mapToDouble(getLength).sum();",
    replace: "double total = 0;\n        for (T item : items) total += getLength.applyAsDouble(item);\n        totalLength = total;",
    why: STREAMS,
  },
  {
    file: "core/com/pedropathing/utils/Utils.java",
    find: "import java.util.Arrays;\nimport java.util.Collections;\nimport java.util.List;\nimport java.util.stream.Collector;\nimport java.util.stream.Collectors;\nimport java.util.stream.Stream;\n",
    replace: "import java.util.ArrayList;\nimport java.util.Arrays;\nimport java.util.Collections;\nimport java.util.List;\n",
    why: STREAMS,
  },
  {
    file: "core/com/pedropathing/utils/Utils.java",
    find: "return list.stream().collect(toUnmodifiableList());",
    replace: "return Collections.unmodifiableList(new ArrayList<>(list));",
    why: STREAMS,
  },
  {
    file: "core/com/pedropathing/utils/Utils.java",
    find: `    public static <T> Collector<T, ?, List<T>> toUnmodifiableList() {
        return Collectors.collectingAndThen(Collectors.toList(), Collections::unmodifiableList);
    }
`,
    replace: "",
    why: STREAMS + " (its only users are patched)",
  },
  {
    file: "core/com/pedropathing/utils/Utils.java",
    find: "return Stream.concat(lhs.stream(), rhs.stream()).collect(toUnmodifiableList());",
    replace: "List<T> out = new ArrayList<>(lhs);\n        out.addAll(rhs);\n        return Collections.unmodifiableList(out);",
    why: STREAMS,
  },
  {
    file: "core/com/pedropathing/config/Memoize.java",
    find: "import java.util.stream.Collectors;\n",
    replace: "import java.util.ArrayList;\n",
    why: STREAMS,
  },
  {
    file: "core/com/pedropathing/config/Memoize.java",
    find: "List<?> dependencies = this.dependencies.stream().map(Supplier::get).collect(Collectors.toList());",
    replace: "List<Object> dependencies = new ArrayList<>();\n        for (Supplier<?> d : this.dependencies) dependencies.add(d.get());",
    why: STREAMS,
  },
  {
    file: "core/com/pedropathing/paths/CompoundPath.java",
    find: "super(new CompoundCurve(paths.stream().map(path -> path.curve).collect(toUnmodifiableList())), modifiers);",
    replace: "super(new CompoundCurve(curvesOf(paths)), modifiers);",
    why: STREAMS,
  },
  {
    file: "core/com/pedropathing/paths/CompoundPath.java",
    find: "    public CompoundPath(Path... paths) {",
    replace: `    private static List<Curve> curvesOf(List<Path> paths) {
        List<Curve> curves = new java.util.ArrayList<>();
        for (Path path : paths) curves.add(path.curve);
        return java.util.Collections.unmodifiableList(curves);
    }

    public CompoundPath(Path... paths) {`,
    why: STREAMS,
  },
  {
    file: "core/com/pedropathing/paths/CompoundPath.java",
    find: "return paths.segments().stream().map(Piecewise.Segment::value).allMatch(Path::hasHeading);",
    replace: "for (Piecewise.Segment<Path> segment : paths.segments()) if (!segment.value().hasHeading()) return false;\n        return true;",
    why: STREAMS,
  },
  {
    file: "core/com/pedropathing/paths/CompoundPath.java",
    find: `        return paths.segments().stream()
                .flatMap(segment -> segment
                        .value()
                        .getSegments(convertChildHeading(parentHeading, segment), concat(modifiers, this.modifiers))
                        .stream())
                .collect(toUnmodifiableList());`,
    replace: `        List<PathSegment> out = new java.util.ArrayList<>();
        for (Piecewise.Segment<Path> segment : paths.segments())
            out.addAll(segment.value().getSegments(convertChildHeading(parentHeading, segment), concat(modifiers, this.modifiers)));
        return java.util.Collections.unmodifiableList(out);`,
    why: STREAMS,
  },
  {
    file: "core/com/pedropathing/paths/curves/bezier/BezierCurve.java",
    find: "import java.util.stream.Collectors;\n",
    replace: "",
    why: STREAMS,
  },
  {
    file: "core/com/pedropathing/paths/curves/bezier/BezierCurve.java",
    find: "this(Arrays.stream(controlPoints).map(Pose::toVector2D).collect(Collectors.toCollection(ArrayList::new)));",
    replace: "this(toVectors(controlPoints));",
    why: STREAMS,
  },
  {
    file: "core/com/pedropathing/paths/curves/bezier/BezierCurve.java",
    find: "    public BezierCurve(Pose... controlPoints) {",
    replace: `    private static ArrayList<Vector2D> toVectors(Pose[] poses) {
        ArrayList<Vector2D> out = new ArrayList<>();
        for (Pose p : poses) out.add(p.toVector2D());
        return out;
    }

    public BezierCurve(Pose... controlPoints) {`,
    why: STREAMS,
  },
];

/** Source roots of the patched library (one per artifact), or null if not installed. */
export function pedroRoots(): string[] | null {
  if (!existsSync(join(PEDRO_DIR, ".complete"))) return null;
  return ARTIFACTS.map((a) => join(PEDRO_DIR, a.name));
}

export function applyPatches(read: (file: string) => string, write: (file: string, text: string) => void): void {
  const files = new Map<string, string>();
  for (const p of PATCHES) {
    const text = files.get(p.file) ?? read(p.file);
    const n = text.split(p.find).length - 1;
    if (n !== 1) throw new Error(`Pedro Pathing ${PEDRO_VERSION}: patch for ${p.file} matched ${n} times (expected 1): ${JSON.stringify(p.find.slice(0, 60))}`);
    files.set(p.file, text.replace(p.find, () => p.replace));
  }
  for (const [f, t] of files) write(f, `${t}`);
}

/**
 * Downloads, verifies, unpacks and patches the library (once). `fetchJar` is injectable for tests.
 */
export async function installPedro(
  log: (s: string) => void = () => {},
  fetchJar: (url: string) => Promise<Uint8Array> = async (url) => {
    const r = await fetch(url);
    if (!r.ok) throw new Error(`download failed: ${url}: HTTP ${r.status}`);
    return new Uint8Array(await r.arrayBuffer());
  },
): Promise<string[]> {
  const ready = pedroRoots();
  if (ready) return ready;
  const tmp = `${PEDRO_DIR}.tmp-${process.pid}`;
  rmSync(tmp, { recursive: true, force: true });
  mkdirSync(tmp, { recursive: true });
  try {
    for (const a of ARTIFACTS) {
      const url = `${MAVEN}/${a.name}/${PEDRO_VERSION}/${a.name}-${PEDRO_VERSION}-sources.jar`;
      log(`downloading ${url}`);
      const jar = await fetchJar(url);
      const digest = createHash("sha256").update(jar).digest("hex");
      if (digest !== a.sha256) throw new Error(`${url}: SHA-256 ${digest} does not match the pinned ${a.sha256}`);
      for (const e of unzip(jar)) {
        if (!e.name.endsWith(".java")) continue;
        if (e.name.includes("..") || e.name.startsWith("/")) throw new Error(`unsafe path in ${url}: ${e.name}`);
        const out = join(tmp, a.name, e.name);
        mkdirSync(dirname(out), { recursive: true });
        // line endings normalized (some files are CRLF) so patches and line numbers are stable
        writeFileSync(out, new TextDecoder().decode(e.data).replace(/\r\n?/g, "\n"));
      }
    }
    applyPatches(
      (f) => readFileSync(join(tmp, f), "utf8"),
      (f, t) => writeFileSync(join(tmp, f), t),
    );
    writeFileSync(join(tmp, ".complete"), `Pedro Pathing ${PEDRO_VERSION} sources from Maven Central, patched by simulation/src/libs/pedro.ts\n`);
    rmSync(PEDRO_DIR, { recursive: true, force: true });
    mkdirSync(dirname(PEDRO_DIR), { recursive: true });
    renameSync(tmp, PEDRO_DIR);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
  log(`Pedro Pathing ${PEDRO_VERSION} installed in ${PEDRO_DIR}`);
  return pedroRoots()!;
}
