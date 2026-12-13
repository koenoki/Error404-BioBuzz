/**
 * Hobby servos used on FTC robots: travel, speed and stall torque, for launcher actuators (a back
 * wall that moves to fit NECTAR or POLLEN, a turret). Values are nominal figures at about 6 V,
 * not checked against current datasheets: confirm yours, and note that real servos under load
 * are slower (time a full sweep) and give a custom spec when it matters.
 */

export interface ServoSpec {
  name: string;
  /** Travel for positions 0 to 1 (deg). */
  rangeDeg: number;
  /** Time to turn 60 deg unloaded (s). */
  secPer60: number;
  /** Stall torque (N m). */
  stallNm: number;
}

const KGCM = 0.0980665; // N m per kg cm

/** Nominal datasheet values (about 6 V). */
export const SERVOS: Record<string, ServoSpec> = Object.fromEntries(
  (
    [
      { name: "goBILDA 2000 Torque", rangeDeg: 300, secPer60: 0.2, stallNm: 25.2 * KGCM },
      { name: "goBILDA 2000 Speed", rangeDeg: 300, secPer60: 0.09, stallNm: 9.3 * KGCM },
      { name: "goBILDA 2000 Super Speed", rangeDeg: 300, secPer60: 0.055, stallNm: 4.0 * KGCM },
      { name: "REV Smart Robot Servo", rangeDeg: 270, secPer60: 0.14, stallNm: 13.5 * KGCM },
      { name: "Axon MINI+", rangeDeg: 355, secPer60: 0.085, stallNm: 8.0 * KGCM },
      { name: "Axon MAX+", rangeDeg: 355, secPer60: 0.115, stallNm: 28.0 * KGCM },
    ] satisfies ServoSpec[]
  ).map((s) => [s.name, s]),
);

/** A servo by library name, or a custom spec. */
export function servoSpec(s: string | Omit<ServoSpec, "name"> & { name?: string }): ServoSpec {
  if (typeof s !== "string") {
    if (!(s.rangeDeg > 0 && s.secPer60 > 0 && s.stallNm > 0)) throw new Error(`servo ${s.name ?? "(custom)"}: rangeDeg, secPer60 and stallNm must be positive`);
    return { name: s.name ?? "custom", ...s };
  }
  const spec = SERVOS[s];
  if (!spec) throw new Error(`unknown servo "${s}"; known: ${Object.keys(SERVOS).join(", ")} (or give { rangeDeg, secPer60, stallNm })`);
  return spec;
}

/** Seconds to move between two positions (0-1), unloaded. */
export function servoTravelS(spec: ServoSpec, from: number, to: number): number {
  return ((Math.abs(to - from) * spec.rangeDeg) / 60) * spec.secPer60;
}
