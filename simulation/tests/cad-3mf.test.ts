import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { loadCad } from "../src/cad/load.ts";
import { massProperties, type PartMesh } from "../src/cad/mesh.ts";
import { parse3mf, parseTransform, to3mf, zipStored } from "../src/cad/threemf.ts";
import { unzip } from "../src/libs/unzip.ts";

const CAD = join(import.meta.dir, "../configs/launchers/cad");

/** A closed axis-aligned box (metres). */
function box(name: string, min: number[], max: number[]): PartMesh {
  const [a, b, c] = min as [number, number, number];
  const [d, e, f] = max as [number, number, number];
  const positions = Float64Array.from([a, b, c, d, b, c, d, e, c, a, e, c, a, b, f, d, b, f, d, e, f, a, e, f]);
  const indices = Uint32Array.from([0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 1, 2, 6, 1, 6, 5, 2, 3, 7, 2, 7, 6, 3, 0, 4, 3, 4, 7]);
  return { name, positions, indices };
}

function bbox(p: PartMesh) {
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < p.positions.length; i += 3) for (let k = 0; k < 3; k++) (min[k] = Math.min(min[k]!, p.positions[i + k]!)), (max[k] = Math.max(max[k]!, p.positions[i + k]!));
  return { min, max };
}

describe("3MF", () => {
  test("round trip keeps names, shape and volume, in any unit", () => {
    const parts = [box("Flywheel", [0, 0, 0], [0.01, 0.02, 0.03]), box("Back Wall", [-0.1, -0.05, 0], [-0.09, 0.05, 0.11])];
    for (const unit of ["millimeter", "meter", "inch"] as const) {
      const back = parse3mf(to3mf(parts, { unit }));
      expect(back.map((p) => p.name)).toEqual(["Flywheel", "Back Wall"]);
      expect(massProperties(back[0]!).volume).toBeCloseTo(0.01 * 0.02 * 0.03, 10);
      expect(massProperties(back[1]!).closed).toBe(true);
      expect(bbox(back[1]!).min[0]).toBeCloseTo(-0.1, 9);
    }
  });

  test("components and build items are placed by their transforms, repeated names numbered", () => {
    // one mesh object (a 1 mm cube in mm), used twice by an assembly: once moved, once turned 90 deg about z
    const model = `<?xml version="1.0"?>
<model unit="millimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02"><resources>
<object id="1" name="Cube" type="model"><mesh><vertices>
<vertex x="0" y="0" z="0"/><vertex x="1" y="0" z="0"/><vertex x="1" y="1" z="0"/><vertex x="0" y="1" z="0"/>
<vertex x="0" y="0" z="1"/><vertex x="1" y="0" z="1"/><vertex x="1" y="1" z="1"/><vertex x="0" y="1" z="1"/>
</vertices><triangles>
<triangle v1="0" v2="2" v3="1"/><triangle v1="0" v2="3" v3="2"/><triangle v1="4" v2="5" v3="6"/><triangle v1="4" v2="6" v3="7"/>
<triangle v1="0" v2="1" v3="5"/><triangle v1="0" v2="5" v3="4"/><triangle v1="1" v2="2" v3="6"/><triangle v1="1" v2="6" v3="5"/>
<triangle v1="2" v2="3" v3="7"/><triangle v1="2" v2="7" v3="6"/><triangle v1="3" v2="0" v3="4"/><triangle v1="3" v2="4" v3="7"/>
</triangles></mesh></object>
<object id="2" name="Asm" type="model"><components>
<component objectid="1" transform="1 0 0 0 1 0 0 0 1 10 0 0"/>
<component objectid="1" transform="0 1 0 -1 0 0 0 0 1 0 0 0"/>
</components></object>
</resources><build><item objectid="2" transform="1 0 0 0 1 0 0 0 1 0 0 5"/></build></model>`;
    const enc = new TextEncoder();
    const pkg = zipStored([
      { name: "_rels/.rels", data: enc.encode(`<Relationships><Relationship Target="/3D/3dmodel.model" Id="r" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>`) },
      { name: "3D/3dmodel.model", data: enc.encode(model) },
    ]);
    const parts = parse3mf(pkg);
    expect(parts.map((p) => p.name)).toEqual(["Cube", "Cube <2>"]);
    const a = bbox(parts[0]!), b = bbox(parts[1]!);
    expect(a.min.map((v) => v * 1000)).toEqual([10, 0, 5].map((v) => expect.closeTo(v, 9)) as never);
    // (x, y) -> (-y, x): the cube spans x in [-1, 0], y in [0, 1]
    expect(b.min[0]! * 1000).toBeCloseTo(-1, 9);
    expect(b.max[0]! * 1000).toBeCloseTo(0, 9);
    expect(b.max[1]! * 1000).toBeCloseTo(1, 9);
    expect(b.min[2]! * 1000).toBeCloseTo(5, 9);
  });

  test("transforms are row-vector 3MF matrices", () => {
    const m = parseTransform("1 0 0 0 1 0 0 0 1 4 5 6");
    expect([m[12], m[13], m[14]]).toEqual([4, 5, 6]);
    expect(() => parseTransform("1 2 3")).toThrow();
  });

  test("the team's Onshape exports load with their part names, in metres", () => {
    const v1 = loadCad(join(CAD, "PollenLauncherV1.3mf"));
    expect(v1.map((p) => p.name).sort()).toEqual(["Back Wall", "Flywheel", "Support Bar 1", "Support Bar 2", "Wall 1", "Wall 2"]);
    const fw = bbox(v1.find((p) => p.name === "Flywheel")!);
    expect((fw.max[0]! - fw.min[0]!) * 1000).toBeCloseTo(96, 0); // 96 mm wheel
    for (const p of v1) expect(massProperties(p).closed).toBe(true);
    const pn = loadCad(join(CAD, "PollenNectarLauncherV1.3mf"));
    expect(pn.map((p) => p.name)).toContain("Pollen Shooter");
    // the exports really are ZIPs with one model file
    expect(unzip(readFileSync(join(CAD, "PollenLauncherRollerV1.3mf"))).map((e) => e.name)).toContain("3D/3dmodel.model");
  });

  test("bad packages fail with a clear message", () => {
    expect(() => parse3mf(zipStored([{ name: "3D/3dmodel.model", data: new TextEncoder().encode("<nothing/>") }]))).toThrow(/no <model>/);
    expect(() => parse3mf(zipStored([{ name: "x.txt", data: new Uint8Array(1) }]))).toThrow(/missing model file/);
  });
});
