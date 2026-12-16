/**
 * CAD loaders for Onshape exports.
 *
 * Preferred: one glTF binary (.glb) of the launcher's Part Studio or Assembly (Onshape: right-click
 * the tab > Export > Format "GLTF", "Export as a single file"). It keeps every part's name and
 * placement, and Onshape writes it in metres. Also accepted: 3MF (Export > "3MF": named parts, units
 * in the file; src/cad/threemf.ts), .gltf (JSON + .bin beside it), and STL (one file per part, the
 * part name is the file name; Onshape's default STL unit is the document's, so give `units` in the
 * design file).
 *
 * Every loader returns metres.
 */
import { readFileSync } from "node:fs";
import { basename, dirname, extname, join } from "node:path";
import { IDENTITY, mulMat, transformPositions, type Mat4, type PartMesh } from "./mesh.ts";
import { parse3mf } from "./threemf.ts";

export const UNIT_SCALE: Record<string, number> = { m: 1, mm: 0.001, cm: 0.01, in: 0.0254 };

/** Loads every part of a CAD file, in metres. `units` applies to STL (glTF is metres by the spec, 3MF names its unit). */
export function loadCad(path: string, units = "mm"): PartMesh[] {
  const ext = extname(path).toLowerCase();
  if (ext === ".stl") return [parseStl(readFileSync(path), basename(path, extname(path)), UNIT_SCALE[units] ?? scaleErr(units))];
  if (ext === ".glb") return parseGlb(readFileSync(path));
  if (ext === ".3mf") return parse3mf(readFileSync(path));
  if (ext === ".gltf") {
    const json = JSON.parse(readFileSync(path, "utf8"));
    const buffers = (json.buffers ?? []).map((b: { uri?: string }) => {
      if (!b.uri) throw new Error("glTF buffer without uri");
      if (b.uri.startsWith("data:")) return Buffer.from(b.uri.slice(b.uri.indexOf(",") + 1), "base64");
      return readFileSync(join(dirname(path), decodeURIComponent(b.uri)));
    });
    return parseGltf(json, buffers);
  }
  throw new Error(`unsupported CAD file ${path}: use .glb/.gltf, .3mf or .stl`);
}

/**
 * Metres per "CAD unit", the unit of `cad.origin` in a design file: the STL `units`, metres for
 * glTF (its unit), millimetres for 3MF (whatever the file's own unit: Onshape writes metres, but
 * people measure in mm).
 */
export function cadUnitScale(file: string, units = "mm"): number {
  const ext = extname(file).toLowerCase();
  if (ext === ".glb" || ext === ".gltf") return 1;
  if (ext === ".3mf") return 0.001;
  return UNIT_SCALE[units] ?? scaleErr(units);
}

function scaleErr(u: string): never {
  throw new Error(`unknown units "${u}"; use ${Object.keys(UNIT_SCALE).join(", ")}`);
}

/** STL, binary or ASCII. Vertices are welded so mass properties and closedness checks work. */
export function parseStl(buf: Uint8Array, name: string, scale = 0.001): PartMesh {
  const head = new TextDecoder().decode(buf.subarray(0, Math.min(buf.length, 512)));
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const binaryCount = buf.length >= 84 ? dv.getUint32(80, true) : -1;
  const isBinary = binaryCount >= 0 && 84 + binaryCount * 50 === buf.length;
  const raw: number[] = [];
  if (isBinary || !/^\s*solid/.test(head)) {
    for (let t = 0; t < binaryCount; t++) {
      const o = 84 + t * 50 + 12;
      for (let k = 0; k < 9; k++) raw.push(dv.getFloat32(o + k * 4, true) * scale);
    }
  } else {
    const text = new TextDecoder().decode(buf);
    const re = /vertex\s+(\S+)\s+(\S+)\s+(\S+)/g;
    let mm: RegExpExecArray | null;
    while ((mm = re.exec(text))) raw.push(Number(mm[1]) * scale, Number(mm[2]) * scale, Number(mm[3]) * scale);
  }
  return weld(name, raw);
}

/** Merges identical vertices (to 1 um). */
function weld(name: string, raw: number[]): PartMesh {
  const map = new Map<string, number>();
  const pos: number[] = [];
  const idx = new Uint32Array(raw.length / 3);
  for (let i = 0; i < raw.length; i += 3) {
    const key = `${Math.round(raw[i]! * 1e6)},${Math.round(raw[i + 1]! * 1e6)},${Math.round(raw[i + 2]! * 1e6)}`;
    let v = map.get(key);
    if (v === undefined) {
      v = pos.length / 3;
      map.set(key, v);
      pos.push(raw[i]!, raw[i + 1]!, raw[i + 2]!);
    }
    idx[i / 3] = v;
  }
  return { name, positions: Float64Array.from(pos), indices: idx };
}

export function parseGlb(buf: Uint8Array): PartMesh[] {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  if (dv.getUint32(0, true) !== 0x46546c67) throw new Error("not a GLB file");
  let off = 12;
  let json: unknown = null;
  let bin: Uint8Array | null = null;
  while (off < buf.length) {
    const len = dv.getUint32(off, true);
    const type = dv.getUint32(off + 4, true);
    const chunk = buf.subarray(off + 8, off + 8 + len);
    if (type === 0x4e4f534a) json = JSON.parse(new TextDecoder().decode(chunk));
    else if (type === 0x004e4942) bin = chunk;
    off += 8 + len;
  }
  if (!json) throw new Error("GLB without JSON chunk");
  return parseGltf(json as Gltf, bin ? [bin] : []);
}

interface Gltf {
  scene?: number;
  scenes?: { nodes: number[] }[];
  nodes?: { name?: string; mesh?: number; children?: number[]; matrix?: number[]; translation?: number[]; rotation?: number[]; scale?: number[] }[];
  meshes?: { name?: string; primitives: { attributes: { POSITION: number }; indices?: number; mode?: number }[] }[];
  accessors?: { bufferView?: number; byteOffset?: number; componentType: number; count: number; type: string }[];
  bufferViews?: { buffer: number; byteOffset?: number; byteLength: number; byteStride?: number }[];
}

function nodeMatrix(n: NonNullable<Gltf["nodes"]>[number]): Mat4 {
  if (n.matrix) return n.matrix;
  const [tx, ty, tz] = n.translation ?? [0, 0, 0];
  const [qx, qy, qz, qw] = n.rotation ?? [0, 0, 0, 1];
  const [sx, sy, sz] = n.scale ?? [1, 1, 1];
  const r = [
    1 - 2 * (qy * qy + qz * qz), 2 * (qx * qy + qz * qw), 2 * (qx * qz - qy * qw),
    2 * (qx * qy - qz * qw), 1 - 2 * (qx * qx + qz * qz), 2 * (qy * qz + qx * qw),
    2 * (qx * qz + qy * qw), 2 * (qy * qz - qx * qw), 1 - 2 * (qx * qx + qy * qy),
  ];
  return [r[0]! * sx, r[1]! * sx, r[2]! * sx, 0, r[3]! * sy, r[4]! * sy, r[5]! * sy, 0, r[6]! * sz, r[7]! * sz, r[8]! * sz, 0, tx!, ty!, tz!, 1];
}

const COMPONENTS: Record<string, number> = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 };

function readAccessor(g: Gltf, buffers: Uint8Array[], i: number): Float64Array {
  const a = g.accessors![i]!;
  const n = COMPONENTS[a.type] ?? 1;
  const out = new Float64Array(a.count * n);
  if (a.bufferView === undefined) return out;
  const bv = g.bufferViews![a.bufferView]!;
  const buf = buffers[bv.buffer]!;
  const size = a.componentType === 5126 || a.componentType === 5125 ? 4 : a.componentType === 5123 || a.componentType === 5122 ? 2 : 1;
  const stride = bv.byteStride ?? size * n;
  const dv = new DataView(buf.buffer, buf.byteOffset + (bv.byteOffset ?? 0) + (a.byteOffset ?? 0));
  for (let e = 0; e < a.count; e++)
    for (let k = 0; k < n; k++) {
      const o = e * stride + k * size;
      out[e * n + k] =
        a.componentType === 5126 ? dv.getFloat32(o, true) : a.componentType === 5125 ? dv.getUint32(o, true) : a.componentType === 5123 ? dv.getUint16(o, true) : a.componentType === 5121 ? dv.getUint8(o) : a.componentType === 5122 ? dv.getInt16(o, true) : dv.getInt8(o);
    }
  return out;
}

/** Every mesh node in the default scene, flattened to the scene frame, named after its node (or mesh). */
export function parseGltf(g: Gltf, buffers: Uint8Array[]): PartMesh[] {
  const parts: PartMesh[] = [];
  const roots = g.scenes?.[g.scene ?? 0]?.nodes ?? (g.nodes ?? []).map((_, i) => i);
  const seen = new Map<string, number>();
  const visit = (ni: number, parent: Mat4, path: string[]) => {
    const n = g.nodes![ni]!;
    const m = mulMat(parent, nodeMatrix(n));
    const label = n.name ?? (n.mesh !== undefined ? g.meshes![n.mesh]!.name : undefined);
    const here = label ? [...path, label] : path;
    if (n.mesh !== undefined) {
      const mesh = g.meshes![n.mesh]!;
      const pos: number[] = [];
      const idx: number[] = [];
      for (const prim of mesh.primitives) {
        if ((prim.mode ?? 4) !== 4) continue; // triangles only
        const base = pos.length / 3;
        const P = transformPositions(readAccessor(g, buffers, prim.attributes.POSITION), m);
        for (const v of P) pos.push(v);
        if (prim.indices !== undefined) for (const v of readAccessor(g, buffers, prim.indices)) idx.push(base + v);
        else for (let v = 0; v < P.length / 3; v++) idx.push(base + v);
      }
      let name = label ?? mesh.name ?? `part${parts.length}`;
      const c = seen.get(name) ?? 0;
      seen.set(name, c + 1);
      if (c > 0) name = `${name} <${c + 1}>`;
      parts.push({ name, positions: Float64Array.from(pos), indices: Uint32Array.from(idx) });
    }
    for (const ch of n.children ?? []) visit(ch, m, here);
  };
  for (const r of roots) visit(r, IDENTITY, []);
  return parts;
}

/** Writes parts as a binary STL (for tests and for exporting generated geometry). */
export function toStl(p: PartMesh, scale = 1000): Uint8Array {
  const n = p.indices.length / 3;
  const buf = new Uint8Array(84 + n * 50);
  const dv = new DataView(buf.buffer);
  dv.setUint32(80, n, true);
  for (let t = 0; t < n; t++) {
    const o = 84 + t * 50 + 12;
    for (let k = 0; k < 3; k++) {
      const v = p.indices[t * 3 + k]! * 3;
      for (let c = 0; c < 3; c++) dv.setFloat32(o + (k * 3 + c) * 4, p.positions[v + c]! * scale, true);
    }
  }
  return buf;
}

/** Writes parts as a GLB (one node per part, positions in metres). */
export function toGlb(parts: PartMesh[]): Uint8Array {
  const chunks: Uint8Array[] = [];
  let offset = 0;
  const bufferViews: unknown[] = [];
  const accessors: unknown[] = [];
  const meshes: unknown[] = [];
  const nodes: unknown[] = [];
  for (const p of parts) {
    const pos = Float32Array.from(p.positions);
    const idx = Uint32Array.from(p.indices);
    const b = bounds(pos);
    for (const arr of [pos, idx]) {
      const bytes = new Uint8Array(arr.buffer.slice(0));
      bufferViews.push({ buffer: 0, byteOffset: offset, byteLength: bytes.length });
      chunks.push(bytes);
      offset += bytes.length;
    }
    accessors.push({ bufferView: bufferViews.length - 2, componentType: 5126, count: pos.length / 3, type: "VEC3", min: b.min, max: b.max });
    accessors.push({ bufferView: bufferViews.length - 1, componentType: 5125, count: idx.length, type: "SCALAR" });
    meshes.push({ name: p.name, primitives: [{ attributes: { POSITION: accessors.length - 2 }, indices: accessors.length - 1 }] });
    nodes.push({ name: p.name, mesh: meshes.length - 1 });
  }
  const json = { asset: { version: "2.0", generator: "biobuzz-sim" }, scene: 0, scenes: [{ nodes: nodes.map((_, i) => i) }], nodes, meshes, accessors, bufferViews, buffers: [{ byteLength: offset }] };
  const pad = (b: Uint8Array, fill: number) => {
    const n = (4 - (b.length % 4)) % 4;
    const o = new Uint8Array(b.length + n).fill(fill);
    o.set(b);
    return o;
  };
  const jsonBytes = pad(new TextEncoder().encode(JSON.stringify(json)), 0x20);
  const bin = pad(concat(chunks), 0);
  const out = new Uint8Array(12 + 8 + jsonBytes.length + 8 + bin.length);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, 0x46546c67, true);
  dv.setUint32(4, 2, true);
  dv.setUint32(8, out.length, true);
  dv.setUint32(12, jsonBytes.length, true);
  dv.setUint32(16, 0x4e4f534a, true);
  out.set(jsonBytes, 20);
  const o2 = 20 + jsonBytes.length;
  dv.setUint32(o2, bin.length, true);
  dv.setUint32(o2 + 4, 0x004e4942, true);
  out.set(bin, o2 + 8);
  return out;
}

function concat(a: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(a.reduce((s, b) => s + b.length, 0));
  let o = 0;
  for (const b of a) (out.set(b, o), (o += b.length));
  return out;
}

function bounds(p: Float32Array): { min: number[]; max: number[] } {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < p.length; i += 3) for (let k = 0; k < 3; k++) (min[k] = Math.min(min[k]!, p[i + k]!)), (max[k] = Math.max(max[k]!, p[i + k]!));
  return { min, max };
}
