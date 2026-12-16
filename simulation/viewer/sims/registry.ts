/**
 * The simulations the viewer offers. The home page (/) lists these; each one owns its pages and
 * its /api/<id>/... routes. To add a simulation: write its page(s) and a routes module, and add an
 * entry here (and its routes in viewer/server.ts).
 */
export interface SimPage {
  label: string;
  href: string;
}

export interface SimEntry {
  id: string;
  title: string;
  /** One or two sentences: what it simulates and what it answers. */
  summary: string;
  /** Main page first: the home page card links to it. */
  pages: SimPage[];
  /** CLI entry point, shown on the card. */
  cli: string;
}

export const SIMULATIONS: SimEntry[] = [
  {
    id: "match",
    title: "FTC match (Autonomous)",
    summary: "Runs the team's Java Autonomous OpModes on the BIOBUZZ field (drivetrain, intake, launchers, camera, HIVE tips and scoring) and shows how each code version of each Autonomous scores.",
    pages: [
      { label: "Autonomous", href: "/autos" },
      { label: "Match", href: "/match" },
      { label: "Optimization", href: "/dashboard" },
    ],
    cli: "bun sim run <OpMode> · bun sim batch <variant>",
  },
  {
    id: "launcher",
    title: "Launcher design",
    summary: "Simulates a launcher from its CAD and materials: the ball squeezed by the flywheel, its flight, and the HIVE CELL. Success rate against flywheel speed, calibrated against the real launcher.",
    pages: [{ label: "Launcher design", href: "/launcher" }],
    cli: "bun sim launcher sweep <design>",
  },
];
