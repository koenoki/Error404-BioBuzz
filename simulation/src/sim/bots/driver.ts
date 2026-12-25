/**
 * The simulator's own drive team for an alliance partner or opponent robot in TELEOP practice.
 * It drives the robot through the same hardware ports robot code would (wheel powers, flywheel
 * velocity, gates, intake, FLOWER arm), so the robot obeys the same physics as ours.
 *
 * What it does, as a reasonable drive team would (Competition Manual TU15):
 *   collect POLLEN (floor, GARDENs, FLOWER bottoms) -> drive to a shooting spot behind its HIVE's
 *   raised CELL -> launch one at a time -> repeat; with 60 s left, robots with a FLOWER arm take
 *   their NECTAR from the LOADING ZONE to FLOWERs (owning one: top-most NECTAR); before the end,
 *   PARK in the LOADING ZONE. It never holds more than 4 (G407) and never puts NECTAR into a
 *   FLOWER before the last 60 s (G410).
 *
 * The skill level sets how fast it drives, how carefully it lines up (heading and flywheel speed
 * error per volley), how many it collects before shooting, how long it hesitates between actions,
 * and whether it goes for FLOWERs and PARK.
 */
import { cellFrame, restTilt } from "../../field/hive.ts";
import { ELEMENT, FLOWER, ROBOT_RULES, ZONES, flowerWallDir, m, type Alliance, type ElementKind } from "../../field/spec.ts";
import { wrapAngle } from "../../field/geometry.ts";
import type { LauncherConfig } from "../../robot/config.ts";
import type { MotorPort } from "../../sdk/ports.ts";
import { Rng } from "../rng.ts";
import type { RobotUnit } from "../robot-unit.ts";
import type { BotDriver, Simulation } from "../simulation.ts";
import { aimFrom } from "./aim.ts";
import { NavGrid } from "./nav.ts";

export type BotLevel = "weak" | "medium" | "strong";

export interface Skill {
  /** Top drive power (0..1). */
  maxPower: number;
  /** Heading error per volley, 1 sigma (deg), and flywheel speed error (fraction). */
  aimDeg: number;
  speedPct: number;
  /** How many it collects before going to shoot (at most 4). */
  carry: number;
  /** Seconds it hesitates after finishing each action. */
  pauseS: number;
  /** Goes for FLOWERs in the last 60 s (needs a FLOWER arm). */
  flowers: boolean;
  /** Seconds of margin it keeps to PARK by the end (0 = doesn't PARK). */
  parkMarginS: number;
}

export const SKILLS: Record<BotLevel, Skill> = {
  weak: { maxPower: 0.45, aimDeg: 4, speedPct: 0.05, carry: 2, pauseS: 1.2, flowers: false, parkMarginS: 0 },
  medium: { maxPower: 0.7, aimDeg: 1.5, speedPct: 0.025, carry: 3, pauseS: 0.5, flowers: true, parkMarginS: 6 },
  strong: { maxPower: 0.95, aimDeg: 0.4, speedPct: 0.008, carry: 4, pauseS: 0.15, flowers: true, parkMarginS: 5 },
};

type Task =
  | { kind: "collect"; id: number; x: number; y: number; flower: number | null; until: number }
  | { kind: "shoot"; x: number; y: number; launcher: string; tps: number; heading: number }
  | { kind: "flower"; flower: number; x: number; y: number; heading: number }
  | { kind: "park"; x: number; y: number }
  | { kind: "idle"; until: number };

/** Element ids each robot is going for, per match, so two robots don't chase one ball. */
const claims = new WeakMap<Simulation, Map<number, number>>();

const other = (a: Alliance): Alliance => (a === "red" ? "blue" : "red");
const nectarOf = (a: Alliance): ElementKind => (a === "red" ? "nectarRed" : "nectarBlue");

export class FieldBot implements BotDriver {
  readonly periodS = 0.02;
  private readonly skill: Skill;
  private readonly rng: Rng;
  private task: Task = { kind: "idle", until: 0 };
  private nav: NavGrid | null = null;
  private path: { x: number; y: number }[] = [];
  private nextPlan = 0;
  private stuck = { x: 0, y: 0, t: 0 };
  private backoffUntil = -1;
  private backoffDir = 0;
  private avoid = new Map<number, number>();
  /** Per-volley line-up error (rad) and speed scale. */
  private aimErr = 0;
  private speedErr = 1;
  private sinceGate = 0;
  /** Shooting: settled on the spot (a looser tolerance holds it there). */
  private settled = false;
  private volleySpeedErr = 1;
  /** While the gate is open for one ball: the queue count when it opened. */
  private gateOpenFor: number | null = null;

  constructor(
    readonly level: BotLevel,
    seed: number,
    readonly tag: string,
  ) {
    this.skill = SKILLS[level];
    this.rng = new Rng(seed).fork(`bot-${tag}`);
  }

  /** INIT: gates closed and the FLOWER arm in, as a drive team's INIT would leave them. */
  init(_sim: Simulation, u: RobotUnit): void {
    for (const l of u.cfg.launchers ?? []) {
      this.gate(u, l, false);
      const port = u.servoPort(l.gate.servo.name);
      if (port) port.actual = port.commanded!;
    }
    this.arm(u, false);
    const pc = u.cfg.flowerPlacer;
    const port = pc ? u.servoPort(pc.servo) : undefined;
    if (port) port.actual = port.commanded!;
    this.pickup(u, false);
    for (const s of u.cfg.intake?.flowerPickup?.servos ?? []) {
      const p = u.servoPort(s.name);
      if (p) p.actual = p.commanded!;
    }
  }

  tick(sim: Simulation, u: RobotUnit, matchT: number): void {
    const p = u.pose();
    const xIn = p.x / m(1);
    const yIn = p.y / m(1);
    this.nav ??= new NavGrid(Math.max(u.cfg.lengthIn, u.cfg.widthIn) / 2 + 1, u.cfg.heightIn);
    const t = matchT;
    this.sinceGate += this.periodS;

    // the drive team always lets go of a 5th (G407) by running the intake out
    const held = sim.heldCount(u);
    const kinds = sim.heldKinds(u);

    if (this.task.kind === "idle" && t >= this.task.until) this.task = this.choose(sim, u, t, xIn, yIn);
    // PARK takes over when time runs short
    if (this.skill.parkMarginS > 0 && this.task.kind !== "park") {
      const zone = ZONES.loading[u.alliance];
      const zx = (zone.xMin + zone.xMax) / 2;
      const zy = (zone.yMin + zone.yMax) / 2;
      const travel = (Math.hypot(zx - xIn, zy - yIn) * m(1)) / (1.4 * this.skill.maxPower) + 1;
      if (ROBOT_RULES.teleopSeconds - t < travel + this.skill.parkMarginS) this.setTask({ kind: "park", x: zx, y: zy }, sim, u);
    }

    const task = this.task;
    let intake = 0;
    let ramp = false;
    switch (task.kind) {
      case "idle":
        this.stop(u);
        break;
      case "collect": {
        const still = sim.pickable().find((b) => b.id === task.id);
        if (!still || t > task.until || held >= 4) {
          if (still && t > task.until) this.giveUp(task.id, t);
          this.done(sim, u, t);
          break;
        }
        // drive so the ball sits in the middle of the intake zone, facing it
        const ic = u.cfg.intake!;
        const reach = (ic.zone.xMinIn + ic.zone.xMaxIn) / 2;
        const bx = still.x / m(1);
        const by = still.y / m(1);
        let heading = Math.atan2(by - yIn, bx - xIn);
        if (still.flower !== null) {
          const w = flowerWallDir(still.flower);
          heading = Math.atan2(w.y, w.x);
        } else {
          // a ball against a wall: square up to the wall, or the robot's corner meets the wall first
          const wall = againstWall(bx, by);
          if (wall) heading = Math.atan2(wall.y, wall.x);
        }
        const d = Math.hypot(bx - xIn, by - yIn);
        const gx = bx - Math.cos(heading) * (still.flower !== null ? reach - 1 : Math.min(d, reach - 1));
        const gy = by - Math.sin(heading) * (still.flower !== null ? reach - 1 : Math.min(d, reach - 1));
        const near = d < reach + 14;
        this.driveTo(sim, u, t, xIn, yIn, p.h, gx, gy, heading, near ? 0.55 : 1, near);
        if (near) intake = 1;
        ramp = still.flower !== null;
        break;
      }
      case "shoot": {
        // once settled on the spot it stays settled within a looser tolerance (no hunting between shots)
        const arrived = this.driveTo(sim, u, t, xIn, yIn, p.h, task.x, task.y, task.heading + this.aimErr, 1, false, this.settled ? 3 : 1.5, this.settled ? 2.5 : 1.5);
        this.settled = arrived;
        const l = u.launchers.find((q) => q.cfg.name === task.launcher)!;
        this.flywheel(u, l.cfg, task.tps * this.speedErr);
        const q = sim.queued(u)[task.launcher] ?? 0;
        const anyLeft = (kinds.pollen > 0 && l.cfg.element === "pollen") || (l.cfg.element === "nectar" && kinds[nectarOf(u.alliance)] > 0);
        const hv = sim.hiveState(u.alliance);
        const tps = Math.abs(l.omega * l.motor.ticksPerRad);
        const ready = arrived && Math.abs(tps - task.tps * this.speedErr) < task.tps * 0.025 && !hv.tipping;
        // one ball at a time: open the gate until a ball has gone, close it, let the flywheel recover
        if (this.gateOpenFor !== null) {
          if (q < this.gateOpenFor || this.sinceGate > 1.5) {
            this.gateOpenFor = null;
            this.sinceGate = 0;
          }
        } else if (ready && q > 0 && this.sinceGate > l.cfg.feedIntervalS) {
          this.gateOpenFor = q;
          this.sinceGate = 0;
          // the next ball: a new error on top of this volley's (the driver's hand is not steady)
          this.speedErr = this.volleySpeedErr * (1 + this.rng.gauss() * this.skill.speedPct * 0.5);
        }
        this.gate(u, l.cfg, this.gateOpenFor !== null);
        intake = 1; // the robot's rollers carry balls up to the gate
        if (!anyLeft && q === 0) {
          this.flywheel(u, l.cfg, 0);
          this.gate(u, l.cfg, false);
          this.done(sim, u, t);
        }
        break;
      }
      case "flower": {
        const arrived = this.driveTo(sim, u, t, xIn, yIn, p.h, task.x, task.y, task.heading, 0.6, true, 1.2, 3);
        this.arm(u, arrived);
        const nectar = kinds[nectarOf(u.alliance)];
        if (nectar === 0 || this.flowerOwned(sim, task.flower, u.alliance)) {
          this.arm(u, false);
          this.done(sim, u, t);
        }
        break;
      }
      case "park": {
        const arrived = this.driveTo(sim, u, t, xIn, yIn, p.h, task.x, task.y, p.h, 1, false, 3, 360);
        if (arrived) this.stop(u);
        for (const l of u.launchers) this.flywheel(u, l.cfg, 0);
        break;
      }
    }
    // a 5th element (G407), or the opponent's NECTAR (G408): run the intake out to let it go
    if (held > ROBOT_RULES.controlLimit || kinds[nectarOf(other(u.alliance))] > 0) intake = -1;
    this.intake(u, intake);
    this.pickup(u, ramp);
  }

  /** Failed to get a ball: leave it for a while, longer each time. */
  private fails = new Map<number, number>();
  private giveUp(id: number, t: number): void {
    const n = (this.fails.get(id) ?? 0) + 1;
    this.fails.set(id, n);
    this.avoid.set(id, t + 5 * 2 ** (n - 1));
  }

  private setTask(task: Task, sim: Simulation, u: RobotUnit): void {
    const c = claims.get(sim);
    if (c) for (const [id, who] of c) if (who === u.index) c.delete(id);
    if (task.kind === "collect") {
      let cm = claims.get(sim);
      if (!cm) claims.set(sim, (cm = new Map()));
      cm.set(task.id, u.index);
    }
    this.task = task;
    this.path = [];
    this.nextPlan = 0;
  }

  private done(sim: Simulation, u: RobotUnit, t: number): void {
    this.setTask({ kind: "idle", until: t + this.skill.pauseS * (0.5 + this.rng.next()) }, sim, u);
  }

  /** The next thing to do. */
  private choose(sim: Simulation, u: RobotUnit, t: number, xIn: number, yIn: number): Task {
    const kinds = sim.heldKinds(u);
    const held = kinds.pollen + kinds.nectarRed + kinds.nectarBlue;
    const endgame = sim.inEndgame();
    const ours = nectarOf(u.alliance);
    // endgame: NECTAR to a FLOWER
    if (endgame && this.skill.flowers && u.cfg.flowerPlacer && kinds[ours] > 0) {
      const f = this.pickFlower(sim, u, xIn, yIn);
      if (f) return this.setAndReturn({ kind: "flower", ...f }, sim, u);
    }
    const pollenLauncher = u.launchers.find((l) => l.cfg.element === "pollen");
    const wantNectar = endgame && this.skill.flowers && !!u.cfg.flowerPlacer;
    const enough = held >= this.skill.carry || (wantNectar && kinds[ours] >= 1);
    if (enough || (held > 0 && !this.nearestBall(sim, u, xIn, yIn, t, wantNectar))) {
      if (kinds.pollen > 0 && pollenLauncher) {
        const s = this.shootingSpot(sim, u, pollenLauncher.cfg, xIn, yIn);
        if (s) {
          this.aimErr = (this.rng.gauss() * this.skill.aimDeg * Math.PI) / 180;
          this.volleySpeedErr = this.speedErr = 1 + this.rng.gauss() * this.skill.speedPct;
          this.settled = false;
          return this.setAndReturn({ kind: "shoot", ...s }, sim, u);
        }
      }
      // NECTAR before the endgame, or without a FLOWER arm: launch it into the CELL
      const nl = u.launchers.find((l) => l.cfg.element === "nectar");
      if (kinds[ours] > 0 && nl && !wantNectar) {
        const s = this.shootingSpot(sim, u, nl.cfg, xIn, yIn);
        if (s) return this.setAndReturn({ kind: "shoot", ...s }, sim, u);
      }
    }
    const ball = held < Math.min(4, Math.max(this.skill.carry, 1)) || (wantNectar && kinds[ours] === 0 && held < 4) ? this.nearestBall(sim, u, xIn, yIn, t, wantNectar) : null;
    if (ball) return this.setAndReturn({ kind: "collect", ...ball, until: t + 4 + Math.hypot(ball.x - xIn, ball.y - yIn) / 30 }, sim, u);
    return { kind: "idle", until: t + 0.5 };
  }

  private setAndReturn(task: Task, sim: Simulation, u: RobotUnit): Task {
    this.setTask(task, sim, u);
    return task;
  }

  /** The closest ball worth taking (inches), skipping ones another robot of ours is after. */
  private nearestBall(sim: Simulation, u: RobotUnit, xIn: number, yIn: number, t: number, nectar: boolean): { id: number; x: number; y: number; flower: number | null } | null {
    const cm = claims.get(sim);
    let best: { id: number; x: number; y: number; flower: number | null; d: number } | null = null;
    const ours = nectarOf(u.alliance);
    for (const b of sim.pickable()) {
      if ((this.avoid.get(b.id) ?? -1) > t) continue;
      const who = cm?.get(b.id);
      if (who !== undefined && who !== u.index) continue;
      if (b.kind !== "pollen" && b.kind !== ours) continue;
      if (b.kind !== "pollen" && !nectar) continue;
      if (b.flower !== null && !u.cfg.intake?.flowerPickup) continue; // its intake cannot reach into a FLOWER
      const x = b.x / m(1);
      const y = b.y / m(1);
      // balls resting against a wall can only be taken head-on: they are fine; under the HIVE
      // legs and pinned against FLOWERs are not worth it
      if (b.flower === null && !this.nav!.nearestFree(x, y)) continue;
      // in a corner, a flat-fronted intake can't get it
      if (b.flower === null && inCorner(x, y)) continue;
      let d = Math.hypot(x - xIn, y - yIn);
      if (nectar && b.kind === ours) d -= 60; // in the endgame, our NECTAR first
      if (!best || d < best.d) best = { id: b.id, x, y, flower: b.flower, d };
    }
    return best;
  }

  /** Where to shoot from: behind the raised CELL of its own HIVE, the free spot nearest the robot. */
  private shootingSpot(sim: Simulation, u: RobotUnit, l: LauncherConfig, xIn: number, yIn: number): { x: number; y: number; launcher: string; tps: number; heading: number } | null {
    const hv = sim.hiveState(u.alliance);
    const f = cellFrame(u.alliance, hv.upCell, restTilt(hv.upCell));
    const hl = Math.hypot(f.along.x, f.along.y) || 1;
    const ox = f.along.x / hl;
    const oy = f.along.y / hl;
    const others = sim.units.filter((q) => q !== u).map((q) => q.pose());
    let best: { x: number; y: number; launcher: string; tps: number; heading: number; d: number } | null = null;
    // on an arc in front of the opening: straight on is best, up to 40 deg to the side
    for (let dist = 30; dist <= 56; dist += 3)
      for (const deg of [0, -8, 8, -16, 16, -24, 24, -32, 32, -40, 40]) {
        const a = (deg * Math.PI) / 180;
        const dx = ox * Math.cos(a) - oy * Math.sin(a);
        const dy = ox * Math.sin(a) + oy * Math.cos(a);
        const x = f.openingCenter.x / m(1) + dx * dist;
        const y = f.openingCenter.y / m(1) + dy * dist;
        const side = Math.abs(deg);
        if (!this.nav!.free(x, y)) continue;
        if (others.some((o) => Math.hypot(o.x / m(1) - x, o.y / m(1) - y) < 22)) continue;
        const aim = aimFrom(l, m(x), m(y), f.openingCenter);
        if (!aim) continue;
        // the flywheel must reach it
        const max = (motorFreeTps(u, l) ?? Infinity) * 0.85;
        if (aim.tps > max) continue;
        const d = Math.hypot(x - xIn, y - yIn) + side * 1.2 + Math.abs(dist - 41) * 0.8;
        if (!best || d < best.d) best = { x, y, launcher: l.name, tps: aim.tps, heading: aim.heading, d };
      }
    return best;
  }

  /** A FLOWER worth our NECTAR: not already ours at the top. Robot pose that puts the arm tip over its axis. */
  private pickFlower(sim: Simulation, u: RobotUnit, xIn: number, yIn: number): { flower: number; x: number; y: number; heading: number } | null {
    const pc = u.cfg.flowerPlacer!;
    let best: { flower: number; x: number; y: number; heading: number; d: number } | null = null;
    sim.flowerContents().forEach((f, i) => {
      if (this.flowerOwned(sim, i, u.alliance)) return;
      if (f.kinds.length * ELEMENT.pollen.diaIn > FLOWER.topHeightIn - 2) return;
      const w = flowerWallDir(i);
      const heading = Math.atan2(w.y, w.x) - Math.atan2(pc.reachIn.yIn, pc.reachIn.xIn);
      const c = Math.cos(heading);
      const s = Math.sin(heading);
      const ax = f.x / m(1);
      const ay = f.y / m(1);
      const x = ax - (pc.reachIn.xIn * c - pc.reachIn.yIn * s);
      const y = ay - (pc.reachIn.xIn * s + pc.reachIn.yIn * c);
      const d = Math.hypot(x - xIn, y - yIn);
      if (!best || d < best.d) best = { flower: i, x, y, heading, d };
    });
    return best;
  }

  private flowerOwned(sim: Simulation, i: number, a: Alliance): boolean {
    const s = sim.flowerScores()[i]!;
    return s.owner === a;
  }

  /**
   * Drives toward (gx, gy) (inches) ending at `heading`: A* waypoints around obstacles and other
   * robots, replanned twice a second; the last stretch straight when `direct`. True on arrival.
   */
  private driveTo(sim: Simulation, u: RobotUnit, t: number, x: number, y: number, h: number, gx: number, gy: number, heading: number, speed: number, direct: boolean, tolIn = 1.5, tolDeg = 4): boolean {
    const dist = Math.hypot(gx - x, gy - y);
    const herr = wrapAngle(heading - h);
    if (dist < tolIn && Math.abs(herr) < (tolDeg * Math.PI) / 180) {
      this.command(u, h, 0, 0, herr * 2.5);
      this.stuck = { x, y, t };
      return true;
    }
    // stuck: no progress for 1.5 s -> back off a little, then try again
    if (t < this.backoffUntil) {
      this.command(u, h, Math.cos(this.backoffDir) * 0.35, Math.sin(this.backoffDir) * 0.35, 0);
      return false;
    }
    if (Math.hypot(x - this.stuck.x, y - this.stuck.y) > 2 || dist < tolIn * 3) this.stuck = { x, y, t };
    else if (t - this.stuck.t > 1.5) {
      this.backoffDir = Math.atan2(y - gy, x - gx) + (this.rng.next() - 0.5) * 2;
      this.backoffUntil = t + 0.5;
      this.stuck = { x, y, t: t + 0.5 };
      this.nextPlan = 0;
      if (this.task.kind === "collect") this.giveUp(this.task.id, t);
      return false;
    }
    let tx = gx;
    let ty = gy;
    const lineClear = this.nav!.clear(x, y, gx, gy);
    if (!(direct && dist < 30) && !lineClear) {
      if (t >= this.nextPlan || !this.path.length) {
        this.nextPlan = t + 0.5;
        this.nav!.setDynamic(
          sim.units
            .filter((q) => q !== u)
            .map((q) => {
              const p = q.pose();
              return { x: p.x / m(1), y: p.y / m(1), r: Math.max(q.cfg.lengthIn, q.cfg.widthIn) / 2 };
            }),
        );
        this.path = this.nav!.plan(x, y, gx, gy) ?? [];
      }
      while (this.path.length > 1 && Math.hypot(this.path[0]!.x - x, this.path[0]!.y - y) < 4) this.path.shift();
      if (this.path.length) {
        tx = this.path[0]!.x;
        ty = this.path[0]!.y;
      }
    }
    const d = Math.hypot(tx - x, ty - y);
    const final = tx === gx && ty === gy;
    // speed: full on the way, slowing over the last 20 in
    // (at least 0.18: less does not overcome the drive's friction, and it would stall short of the spot)
    const v = Math.max(Math.min(0.18, (dist / tolIn) * 0.1), Math.min(1, final ? dist / 20 + 0.08 : 1) * this.skill.maxPower * speed);
    const vx = d > 1e-6 ? ((tx - x) / d) * v : 0;
    const vy = d > 1e-6 ? ((ty - y) / d) * v : 0;
    // turning: at least 0.08 while off by more than the tolerance (less does not turn the robot)
    let turn = Math.max(-0.6, Math.min(0.6, herr * 1.6)) * Math.max(0.5, this.skill.maxPower);
    if (Math.abs(herr) > (tolDeg * Math.PI) / 180) turn = Math.sign(herr) * Math.max(0.08, Math.abs(turn));
    this.command(u, h, vx, vy, turn);
    return false;
  }

  /** Field-frame velocity command (power units) and turn rate (+ CCW) to wheel powers, mixed as the team's TeleOp does. */
  private command(u: RobotUnit, h: number, vx: number, vy: number, turn: number): void {
    const c = Math.cos(h);
    const s = Math.sin(h);
    const f = c * vx + s * vy;
    const l = -s * vx + c * vy;
    const w = u.cfg.drivetrain.wheels;
    let lf = f - l - turn;
    let rf = f + l + turn;
    let lb = f + l - turn;
    let rb = f - l + turn;
    const mx = Math.max(1, Math.abs(lf), Math.abs(rf), Math.abs(lb), Math.abs(rb));
    lf /= mx;
    rf /= mx;
    lb /= mx;
    rb /= mx;
    const set = (name: string, sign: number, p: number) => {
      const port = u.motorPort(name);
      if (port) {
        port.velocityCommand = false;
        port.power = p * sign;
      }
    };
    set(w.leftFront.name, w.leftFront.forwardSign, lf);
    set(w.rightFront.name, w.rightFront.forwardSign, rf);
    set(w.leftBack.name, w.leftBack.forwardSign, lb);
    set(w.rightBack.name, w.rightBack.forwardSign, rb);
  }

  private stop(u: RobotUnit): void {
    this.command(u, 0, 0, 0, 0);
  }

  private flywheel(u: RobotUnit, l: LauncherConfig, tps: number): void {
    const port = u.motorPort(l.motor.name);
    if (!port) return;
    port.mode = "RUN_USING_ENCODER";
    port.velocityCommand = true;
    port.velocityTarget = tps * l.launchSign;
  }

  private gate(u: RobotUnit, l: LauncherConfig, open: boolean): void {
    const port = u.servoPort(l.gate.servo.name);
    if (!port) return;
    const [lo, hi] = l.gate.openRange;
    port.pwmEnabled = true;
    port.commanded = open ? (lo + hi) / 2 : lo > 0.05 ? 0 : 1;
  }

  private arm(u: RobotUnit, out: boolean): void {
    const pc = u.cfg.flowerPlacer;
    const port = pc ? u.servoPort(pc.servo) : undefined;
    if (!pc || !port) return;
    const [lo, hi] = pc.deployedRange;
    port.pwmEnabled = true;
    port.commanded = out ? (lo + hi) / 2 : lo > 0.05 ? 0 : 1;
  }

  /** Brings the FLOWER pickup down (a ramp to the floor) or stows it. */
  private pickup(u: RobotUnit, down: boolean): void {
    for (const s of u.cfg.intake?.flowerPickup?.servos ?? []) {
      const port = u.servoPort(s.name);
      if (!port) continue;
      port.pwmEnabled = true;
      port.commanded = down ? (s.deployedRange[0] + s.deployedRange[1]) / 2 : s.stowed;
    }
  }

  private intake(u: RobotUnit, dir: number): void {
    const ic = u.cfg.intake;
    if (!ic) return;
    for (const im of ic.motors) {
      const port = u.motorPort(im.name) as MotorPort | undefined;
      if (port) {
        port.velocityCommand = false;
        port.power = dir * im.inSign;
      }
    }
  }
}

/** The outward normal of the wall a ball (inches) rests against, if any. */
function againstWall(x: number, y: number): { x: number; y: number } | null {
  const lim = 72 - 4;
  if (x > lim) return { x: 1, y: 0 };
  if (x < -lim) return { x: -1, y: 0 };
  if (y > lim) return { x: 0, y: 1 };
  if (y < -lim) return { x: 0, y: -1 };
  return null;
}

function inCorner(x: number, y: number): boolean {
  return Math.abs(x) > 72 - 5 && Math.abs(y) > 72 - 5;
}

function motorFreeTps(u: RobotUnit, l: LauncherConfig): number | null {
  const port = u.motorPort(l.motor.name);
  return port ? (port.maxRpm * port.ticksPerRev) / 60 : null;
}
