/**
 * The other robots of a TELEOP practice match: an alliance partner and up to two opponents, each
 * a robot config (configs/robots, default practice-bot) with a skill level, at a start pose of its
 * alliance (the ones ours does not use).
 */
import { join } from "node:path";
import type { Alliance } from "../../field/spec.ts";
import { loadRobotConfig, type RobotConfig } from "../../robot/config.ts";
import type { OtherRobot } from "../simulation.ts";
import type { StartPose } from "../scenario.ts";
import { loadStarts } from "../starts.ts";
import { FieldBot, SKILLS, type BotLevel } from "./driver.ts";

export { FieldBot, SKILLS, type BotLevel };

export interface BotSlot {
  role: "partner" | "opponent";
  /** Robot config name under configs/robots or a path (default practice-bot). */
  robot?: string;
  level: BotLevel;
  /** Start name (configs/starts.yaml); default: a free start of its alliance. */
  start?: string;
}

/** A lineup: "partner:strong,opponent:medium,opponent:weak" (robot optional: "partner:strong:two-shooter-bot"). */
export function parseLineup(spec: string): BotSlot[] {
  if (!spec.trim() || spec === "none") return [];
  return spec.split(",").map((part) => {
    const [role, level, robot] = part.trim().split(":");
    if (role !== "partner" && role !== "opponent") throw new Error(`lineup: "${part}": role must be partner or opponent`);
    if (!level || !(level in SKILLS)) throw new Error(`lineup: "${part}": level must be one of ${Object.keys(SKILLS).join(", ")}`);
    return { role, level: level as BotLevel, ...(robot ? { robot } : {}) };
  });
}

/** Default starts tried in order for each alliance (configs/starts.yaml). */
const START_ORDER = ["hive", "pos1", "pos2", "hive-far"];

export function buildOthers(us: { alliance: Alliance; startName?: string }, slots: BotSlot[], seed: number, robotsDir: string): OtherRobot[] {
  const starts = loadStarts();
  const used = new Set<string>(us.startName ? [us.startName] : []);
  const partners = slots.filter((s) => s.role === "partner").length;
  const opponents = slots.filter((s) => s.role === "opponent").length;
  if (partners > 1) throw new Error("lineup: at most one alliance partner");
  if (opponents > 2) throw new Error("lineup: at most two opponents");
  const them: Alliance = us.alliance === "red" ? "blue" : "red";
  const configs = new Map<string, RobotConfig>();
  return slots.map((slot, k) => {
    const alliance = slot.role === "partner" ? us.alliance : them;
    let startName = slot.start;
    if (!startName) {
      startName = START_ORDER.map((s) => `${alliance}-${s}`).find((n) => starts[n] && !used.has(n));
      if (!startName) throw new Error(`lineup: no free start for ${alliance}`);
    }
    used.add(startName);
    const start: StartPose | undefined = starts[startName];
    if (!start) throw new Error(`lineup: unknown start "${startName}"`);
    const robot = slot.robot ?? "practice-bot";
    let config = configs.get(robot);
    if (!config) configs.set(robot, (config = loadRobotConfig(robot.endsWith(".yaml") ? robot : join(robotsDir, `${robot}.yaml`))));
    const n = slot.role === "partner" ? "Partner" : `Opponent ${slots.slice(0, k + 1).filter((s) => s.role === "opponent").length}`;
    return { config, start, role: slot.role, label: `${n} (${slot.level})`, driver: new FieldBot(slot.level, seed, `${slot.role}${k}`) };
  });
}
