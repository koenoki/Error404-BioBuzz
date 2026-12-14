/**
 * Material library shared by every simulation: density, stiffness, friction and restitution.
 *
 * Values are typical datasheet numbers, not measurements of the team's parts. Everything a
 * launcher's grip depends on (the ball's squish, ball-on-wheel friction) is marked (estimate) and
 * is what calibration against the real launcher adjusts (src/launcher/calibrate.ts).
 *
 * Units: SI (kg/m^3, Pa).
 */

export interface Material {
  name: string;
  /** Solid density (kg/m^3). 3D-printed parts are lighter: see printedDensity(). */
  density: number;
  /** Young's modulus (Pa) and Poisson's ratio, for the surface's share of the contact compliance. */
  youngsPa: number;
  poisson: number;
  /**
   * Friction against a BIOBUZZ ball when no pair is listed in PAIRS: static and kinetic. A ball
   * on this surface uses these directly (the ball's own surface is already folded in).
   */
  muStatic: number;
  muKinetic: number;
  /**
   * How much of the ball's bounce survives on this surface (1 = rigid; soft rubbers absorb).
   * The pair's restitution is the ball's own (drop test on a hard floor) times this.
   */
  restitutionFactor: number;
  /** Rolling resistance coefficient (lever arm / radius). */
  rolling: number;
  note?: string;
}

/** Young's modulus from Shore A hardness (Gent's relation), Pa. */
export function shoreAToPa(shore: number): number {
  return (1e6 * 0.0981 * (56 + 7.62336 * shore)) / (0.137505 * (254 - 2.54 * shore));
}

const M = (m: Material): [string, Material] => [m.name, m];

export const MATERIALS: Record<string, Material> = Object.fromEntries([
  M({ name: "PETG", density: 1270, youngsPa: 2.1e9, poisson: 0.38, muStatic: 0.35, muKinetic: 0.3, restitutionFactor: 1, rolling: 0.01, note: "3D print (estimate for ball friction)" }),
  M({ name: "PLA", density: 1240, youngsPa: 3.5e9, poisson: 0.36, muStatic: 0.33, muKinetic: 0.28, restitutionFactor: 1, rolling: 0.01, note: "3D print (estimate for ball friction)" }),
  M({ name: "ABS", density: 1050, youngsPa: 2.0e9, poisson: 0.35, muStatic: 0.35, muKinetic: 0.3, restitutionFactor: 1, rolling: 0.01 }),
  M({ name: "Nylon", density: 1140, youngsPa: 1.7e9, poisson: 0.39, muStatic: 0.3, muKinetic: 0.25, restitutionFactor: 1, rolling: 0.01 }),
  M({ name: "TPU95A", density: 1210, youngsPa: shoreAToPa(95), poisson: 0.48, muStatic: 0.9, muKinetic: 0.75, restitutionFactor: 0.85, rolling: 0.03, note: "flexible 3D print, Shore 95A (friction estimate)" }),
  M({ name: "TPU85A", density: 1200, youngsPa: shoreAToPa(85), poisson: 0.48, muStatic: 1.0, muKinetic: 0.85, restitutionFactor: 0.8, rolling: 0.04, note: "flexible 3D print, Shore 85A (friction estimate)" }),
  M({ name: "Compliant35A", density: 1100, youngsPa: shoreAToPa(35), poisson: 0.49, muStatic: 1.1, muKinetic: 0.95, restitutionFactor: 0.6, rolling: 0.06, note: "compliant wheel, Shore 35A (estimate); give the wheel's weighed mass" }),
  M({ name: "Compliant45A", density: 1100, youngsPa: shoreAToPa(45), poisson: 0.49, muStatic: 1.05, muKinetic: 0.9, restitutionFactor: 0.65, rolling: 0.05, note: "compliant wheel, Shore 45A (estimate)" }),
  M({ name: "Compliant60A", density: 1100, youngsPa: shoreAToPa(60), poisson: 0.49, muStatic: 1.0, muKinetic: 0.85, restitutionFactor: 0.7, rolling: 0.04, note: "compliant wheel, Shore 60A (estimate)" }),
  M({ name: "Rubber", density: 1150, youngsPa: shoreAToPa(70), poisson: 0.49, muStatic: 1.0, muKinetic: 0.85, restitutionFactor: 0.75, rolling: 0.04 }),
  M({ name: "Aluminum", density: 2700, youngsPa: 69e9, poisson: 0.33, muStatic: 0.3, muKinetic: 0.25, restitutionFactor: 1, rolling: 0.005 }),
  M({ name: "Steel", density: 7850, youngsPa: 200e9, poisson: 0.29, muStatic: 0.3, muKinetic: 0.25, restitutionFactor: 1, rolling: 0.005 }),
  M({ name: "Polycarbonate", density: 1200, youngsPa: 2.4e9, poisson: 0.37, muStatic: 0.3, muKinetic: 0.25, restitutionFactor: 1, rolling: 0.01 }),
  M({ name: "HDPE", density: 950, youngsPa: 0.9e9, poisson: 0.42, muStatic: 0.25, muKinetic: 0.2, restitutionFactor: 1, rolling: 0.01 }),
  M({ name: "FieldTile", density: 200, youngsPa: 20e6, poisson: 0.3, muStatic: 0.6, muKinetic: 0.5, restitutionFactor: 0.6, rolling: 0.05, note: "EVA foam field tile (estimate)" }),
  M({ name: "Rigid", density: 1000, youngsPa: 1e12, poisson: 0.3, muStatic: 0.3, muKinetic: 0.25, restitutionFactor: 1, rolling: 0.005, note: "ideal rigid surface, for tests" }),
]);

/** Case-insensitive lookup (also accepts "TPU 95A", "tpu-95a"). */
export function material(name: string): Material {
  const key = name.replace(/[\s_-]/g, "").toLowerCase();
  for (const m of Object.values(MATERIALS)) if (m.name.toLowerCase() === key) return m;
  throw new Error(`unknown material "${name}"; known: ${Object.keys(MATERIALS).join(", ")}`);
}

/** Plane-strain modulus E/(1-nu^2) of one side of a contact. */
export function planeStrain(m: Material): number {
  return m.youngsPa / (1 - m.poisson * m.poisson);
}

/**
 * Effective density of a 3D-printed part: solid walls of `shellM` thickness over its surface,
 * `infill` (0-1) inside. surfaceArea and volume come from the part's mesh.
 */
export function printedDensity(m: Material, infill: number, volume: number, surfaceArea: number, shellM = 1.2e-3): number {
  const shell = Math.min(1, (shellM * surfaceArea) / Math.max(volume, 1e-12));
  return m.density * (shell + (1 - shell) * Math.max(0, Math.min(1, infill)));
}
