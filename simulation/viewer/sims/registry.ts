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
    id: "teleop",
    title: "FTC TELEOP practice",
    summary: "Drive our robot through a 2:00 TELEOP with the keyboard or a gamepad, running the team's TELEOP code, with an alliance partner and opponents the simulator drives (weak, medium or strong). Every match is saved with its inputs, to re-run against fixed or new code.",
    pages: [{ label: "TELEOP", href: "/teleop" }],
    cli: "bun sim teleop run <OpMode> --inputs <replay>",
  },
  {
    id: "launcher",
    title: "Launcher design",
    summary: "Simulates a launcher from its CAD and materials: the ball squeezed by the flywheel, its flight, and the HIVE CELL. Success rate against flywheel speed, calibrated against the real launcher.",
    pages: [{ label: "Launchers", href: "/launcher" }],
    cli: "bun sim launcher report <design>",
  },
];
