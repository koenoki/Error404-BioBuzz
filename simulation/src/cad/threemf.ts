/**
 * 3MF (3D Manufacturing Format) reader and writer, for Onshape exports.
 *
 * Onshape: right-click a Part Studio or Assembly tab > Export > Format "3MF". A 3MF file is a ZIP
 * holding one or more XML model files. Each `<object>` is a named part (its triangle `<mesh>`) or an
 * assembly of other objects (`<components>`, each with a transform, possibly in another model file
 * of the package: the production extension's `p:path`). The `<build>` lists what is placed, with
 * transforms. The model's `unit` attribute (Onshape writes "meter") scales everything.
 *
 * Parts are returned in metres, flattened to the build frame, named after their object (the part
 * name in Onshape). Repeated names get " <2>", " <3>", as the glTF loader does.
 */
import { unzip } from "../libs/unzip.ts";
import { IDENTITY, mulMat, transformPositions, type Mat4, type PartMesh } from "./mesh.ts";

/** Metres per 3MF unit. */
export const THREEMF_UNITS: Record<string, number> = { micron: 1e-6, millimeter: 1e-3, centimeter: 1e-2, inch: 0.0254, foot: 0.3048, meter: 1 };

interface Obj {
  id: string;
  name: string | null;
  mesh: { positions: Float64Array; indices: Uint32Array } | null;
  components: { path: string; id: string; transform: Mat4 }[];
}

interface ModelFile {
  unit: number;
  objects: Map<string, Obj>;
  build: { path: string; id: string; transform: Mat4 }[];
}

const DEFAULT_MODEL = "/3D/3dmodel.model";

function attrs(tag: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of tag.matchAll(/([\w:.-]+)\s*=\s*"([^"]*)"/g)) out[m[1]!] = m[2]!;
  return out;
}

function decodeXml(s: string): string {
  return s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n))).replace(/&amp;/g, "&");
}

/** A 3MF transform "m00 m01 m02 m10 m11 m12 m20 m21 m22 m30 m31 m32" (row vectors: p' = p M) as a column-major Mat4. */
export function parseTransform(t: string | undefined): Mat4 {
  if (!t) return IDENTITY;
  const v = t.trim().split(/\s+/).map(Number);
  if (v.length !== 12 || v.some((x) => !Number.isFinite(x))) throw new Error(`3MF: bad transform "${t}"`);
  return [v[0]!, v[1]!, v[2]!, 0, v[3]!, v[4]!, v[5]!, 0, v[6]!, v[7]!, v[8]!, 0, v[9]!, v[10]!, v[11]!, 1];
}

function parseModel(xml: string, path: string): ModelFile {
  const model = /<model\b([^>]*)>/.exec(xml);
  if (!model) throw new Error(`3MF ${path}: no <model> element`);
  const unitName = attrs(model[1]!).unit ?? "millimeter";
  const unit = THREEMF_UNITS[unitName];
  if (unit === undefined) throw new Error(`3MF ${path}: unknown unit "${unitName}"`);
  const objects = new Map<string, Obj>();
  for (const m of xml.matchAll(/<object\b([^>]*?)(\/>|>([\s\S]*?)<\/object>)/g)) {
    const a = attrs(m[1]!);
    const body = m[3] ?? "";
    const obj: Obj = { id: a.id!, name: a.name !== undefined ? decodeXml(a.name) : null, mesh: null, components: [] };
    const meshM = /<mesh\b[^>]*>([\s\S]*?)<\/mesh>/.exec(body);
    if (meshM) {
      const pos: number[] = [];
      const idx: number[] = [];
      for (const v of meshM[1]!.matchAll(/<vertex\b([^>]*)\/?>/g)) {
        const va = attrs(v[1]!);
        pos.push(Number(va.x), Number(va.y), Number(va.z));
      }
      const nv = pos.length / 3;
      for (const t of meshM[1]!.matchAll(/<triangle\b([^>]*)\/?>/g)) {
        const ta = attrs(t[1]!);
        const tri = [Number(ta.v1), Number(ta.v2), Number(ta.v3)];
        if (tri.some((k) => !Number.isInteger(k) || k < 0 || k >= nv)) throw new Error(`3MF ${path}: object ${obj.id} has a triangle with a bad vertex index`);
        idx.push(...tri);
      }
      if (pos.some((x) => !Number.isFinite(x))) throw new Error(`3MF ${path}: object ${obj.id} has a bad vertex`);
      obj.mesh = { positions: Float64Array.from(pos), indices: Uint32Array.from(idx) };
    }
    for (const c of body.matchAll(/<component\b([^>]*)\/?>/g)) {
      const ca = attrs(c[1]!);
      obj.components.push({ path: ca["p:path"] ?? path, id: ca.objectid!, transform: parseTransform(ca.transform) });
    }
    objects.set(obj.id, obj);
  }
  const build: ModelFile["build"] = [];
  const buildM = /<build\b[^>]*>([\s\S]*?)<\/build>/.exec(xml);
  if (buildM)
    for (const it of buildM[1]!.matchAll(/<item\b([^>]*)\/?>/g)) {
      const ia = attrs(it[1]!);
      build.push({ path: ia["p:path"] ?? path, id: ia.objectid!, transform: parseTransform(ia.transform) });
    }
  return { unit, objects, build };
}

/** The root model's path, from the package relationships (default /3D/3dmodel.model). */
function rootModelPath(files: Map<string, Uint8Array>): string {
  const rels = files.get("/_rels/.rels");
  if (rels) {
    for (const m of new TextDecoder().decode(rels).matchAll(/<Relationship\b([^>]*)\/?>/g)) {
      const a = attrs(m[1]!);
      if (a.Type?.endsWith("/3dmodel") && a.Target) return a.Target.startsWith("/") ? a.Target : `/${a.Target}`;
    }
  }
  return DEFAULT_MODEL;
}

/** Every part of a 3MF package, in metres, in the build frame. */
export function parse3mf(buf: Uint8Array): PartMesh[] {
  const files = new Map<string, Uint8Array>();
  for (const e of unzip(buf)) files.set(e.name.startsWith("/") ? e.name : `/${e.name}`, e.data);
  const rootPath = rootModelPath(files);
  const models = new Map<string, ModelFile>();
  const model = (path: string): ModelFile => {
    let mf = models.get(path);
    if (!mf) {
      const data = files.get(path);
      if (!data) throw new Error(`3MF: missing model file ${path}`);
      mf = parseModel(new TextDecoder().decode(data), path);
      models.set(path, mf);
    }
    return mf;
  };
  const root = model(rootPath);
  const parts: PartMesh[] = [];
  const seen = new Map<string, number>();
  const visit = (path: string, id: string, m: Mat4, label: string | null, depth: number) => {
    if (depth > 32) throw new Error("3MF: components nest too deep (a cycle?)");
    const mf = model(path);
    const obj = mf.objects.get(id);
    if (!obj) throw new Error(`3MF ${path}: no object ${id}`);
    // vertices are in the file's own unit: scale them to metres before the (metre) transforms
    const here = mulMat(m, mf.unit === 1 ? IDENTITY : [mf.unit, 0, 0, 0, 0, mf.unit, 0, 0, 0, 0, mf.unit, 0, 0, 0, 0, 1]);
    const name = obj.name ?? label;
    if (obj.mesh && obj.mesh.indices.length) {
      let n = name ?? `part${parts.length + 1}`;
      const c = seen.get(n) ?? 0;
      seen.set(n, c + 1);
      if (c > 0) n = `${n} <${c + 1}>`;
      parts.push({ name: n, positions: transformPositions(obj.mesh.positions, here), indices: obj.mesh.indices });
    }
    for (const comp of obj.components) {
      // a component's transform is in its parent's units: scale its translation to metres
      visit(comp.path, comp.id, mulMat(m, scaleTranslation(comp.transform, mf.unit)), name, depth + 1);
    }
  };
  for (const it of root.build) visit(it.path, it.id, scaleTranslation(it.transform, root.unit), null, 0);
  if (!parts.length) throw new Error("3MF: no parts with triangles in the build");
  return parts;
}

function scaleTranslation(t: Mat4, unit: number): Mat4 {
  if (unit === 1) return t;
  const o = [...t];
  o[12]! *= unit;
  o[13]! *= unit;
  o[14]! *= unit;
  return o;
}

// ------------------------------------------------------------------ writer (tests, exports)

/** Writes parts (metres) as a 3MF package in millimetres, one object per part. */
export function to3mf(parts: PartMesh[], opts: { unit?: keyof typeof THREEMF_UNITS } = {}): Uint8Array {
  const unit = opts.unit ?? "millimeter";
  const k = 1 / THREEMF_UNITS[unit]!;
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/"/g, "&quot;");
  const objs: string[] = [];
  const items: string[] = [];
  parts.forEach((p, i) => {
    const v: string[] = [];
    for (let j = 0; j < p.positions.length; j += 3) v.push(`<vertex x="${p.positions[j]! * k}" y="${p.positions[j + 1]! * k}" z="${p.positions[j + 2]! * k}"/>`);
    const t: string[] = [];
    for (let j = 0; j < p.indices.length; j += 3) t.push(`<triangle v1="${p.indices[j]}" v2="${p.indices[j + 1]}" v3="${p.indices[j + 2]}"/>`);
    objs.push(`<object id="${i + 1}" name="${esc(p.name)}" type="model"><mesh><vertices>${v.join("")}</vertices><triangles>${t.join("")}</triangles></mesh></object>`);
    items.push(`<item objectid="${i + 1}"/>`);
  });
  const model = `<?xml version="1.0" encoding="UTF-8"?>\n<model unit="${unit}" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02"><resources>${objs.join("")}</resources><build>${items.join("")}</build></model>`;
  const rels = `<?xml version="1.0" encoding="UTF-8"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>`;
  const types = `<?xml version="1.0" encoding="UTF-8"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/></Types>`;
  const enc = new TextEncoder();
  return zipStored([
    { name: "[Content_Types].xml", data: enc.encode(types) },
    { name: "_rels/.rels", data: enc.encode(rels) },
    { name: "3D/3dmodel.model", data: enc.encode(model) },
  ]);
}

/** A ZIP with stored (uncompressed) entries. */
export function zipStored(entries: { name: string; data: Uint8Array }[]): Uint8Array {
  const enc = new TextEncoder();
  const locals: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  for (const e of entries) {
    const name = enc.encode(e.name);
    const crc = crc32(e.data);
    const lh = new Uint8Array(30 + name.length);
    const l = new DataView(lh.buffer);
    l.setUint32(0, 0x04034b50, true);
    l.setUint16(4, 20, true);
    l.setUint32(14, crc, true);
    l.setUint32(18, e.data.length, true);
    l.setUint32(22, e.data.length, true);
    l.setUint16(26, name.length, true);
    lh.set(name, 30);
    const ch = new Uint8Array(46 + name.length);
    const c = new DataView(ch.buffer);
    c.setUint32(0, 0x02014b50, true);
    c.setUint16(4, 20, true);
    c.setUint16(6, 20, true);
    c.setUint32(16, crc, true);
    c.setUint32(20, e.data.length, true);
    c.setUint32(24, e.data.length, true);
    c.setUint16(28, name.length, true);
    c.setUint32(42, offset, true);
    ch.set(name, 46);
    locals.push(lh, e.data);
    central.push(ch);
    offset += lh.length + e.data.length;
  }
  const cdSize = central.reduce((s, b) => s + b.length, 0);
  const end = new Uint8Array(22);
  const ed = new DataView(end.buffer);
  ed.setUint32(0, 0x06054b50, true);
  ed.setUint16(8, entries.length, true);
  ed.setUint16(10, entries.length, true);
  ed.setUint32(12, cdSize, true);
  ed.setUint32(16, offset, true);
  const all = [...locals, ...central, end];
  const out = new Uint8Array(all.reduce((s, b) => s + b.length, 0));
  let o = 0;
  for (const b of all) (out.set(b, o), (o += b.length));
  return out;
}

let CRC_TABLE: Uint32Array | null = null;
function crc32(d: Uint8Array): number {
  if (!CRC_TABLE) {
    CRC_TABLE = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      CRC_TABLE[n] = c >>> 0;
    }
  }
  let c = 0xffffffff;
  for (let i = 0; i < d.length; i++) c = CRC_TABLE[(c ^ d[i]!) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
