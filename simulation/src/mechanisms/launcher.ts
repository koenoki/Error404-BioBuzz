/**
 * Flywheel launcher abstraction (requirement R-P3).
 *
 * The flywheel is a 1-DOF rotor driven by its motor through the hub firmware, so spin-up follows
 * the team's PIDF exactly. The gate is a servo; while its physical position is inside the
 * configured open range, stored elements feed one at a time (feedIntervalS apart). A fed ball
 * leaves at efficiency x surface speed along the hood angle, with random speed/angle spread, and
 * takes a fraction of the flywheel's speed with it.
 */
import type { LauncherConfig } from "../robot/config.ts";
import type { MotorUnit } from "../physics/motor.ts";
import type { ServoPort } from "../sdk/ports.ts";
import type { Rng } from "../sim/rng.ts";
import { ELEMENT } from "../field/spec.ts";

export interface ShotRequest {
  launcher: string;
  element: "pollen" | "nectar";
  /** Exit speed (m/s), elevation and yaw relative to the robot (rad). */
  speed: number;
  /** Flywheel surface speed (m/s) at the feed, before efficiency and spread. */
  surface: number;
  elevation: number;
  yaw: number;
  /** Robot-frame exit point (m). */
  ex: number;
  ey: number;
  ez: number;
  /** Spin about the ball's path (rad/s): backspin (+ lifts) and sidespin (+ counter-clockwise from above). */
  backspin: number;
  sidespin: number;
}

export class Launcher {
  omega = 0; // flywheel speed in the launching direction... stored in motor-hardware direction
  private sinceFeed = Infinity;
  shots = 0;
  constructor(
    readonly cfg: LauncherConfig,
    readonly motor: MotorUnit,
    readonly gate: ServoPort,
    private readonly spreadScale: number,
    private readonly efficiencyScale: number,
  ) {}

  /** Advances the flywheel. */
  stepRotor(battery: number, dt: number): void {
    this.omega = stepRotor(this.motor, this.cfg.flywheelInertia, this.omega, battery, dt);
  }

  gateOpen(): boolean {
    const [lo, hi] = this.cfg.gate.openRange;
    return this.gate.pwmEnabled && this.gate.actual >= lo && this.gate.actual <= hi;
  }

  /** Surface speed in the launching direction (m/s). */
  surfaceSpeed(): number {
    return this.omega * this.cfg.launchSign * this.cfg.flywheelRadiusIn * 0.0254;
  }

  /**
   * Called every step with whether an element of this launcher's kind is stored.
   * Returns a shot if one leaves now, or "dropped" if a ball was fed into a wheel too slow to launch it.
   */
  stepFeed(hasElement: boolean, dt: number, rng: Rng): ShotRequest | "dropped" | null {
    this.sinceFeed += dt;
    if (!hasElement || !this.gateOpen() || this.sinceFeed < this.cfg.feedIntervalS) return null;
    this.sinceFeed = 0;
    const surface = this.surfaceSpeed();
    if (surface < this.cfg.minSurfaceSpeed) {
      // the ball reaches a wheel that can't launch it: it dribbles out in front of the robot
      return "dropped";
    }
    this.shots++;
    const sp = this.cfg.spread;
    const speed = surface * this.cfg.exitEfficiency * this.efficiencyScale * (1 + rng.gauss() * (sp.speedPct / 100) * this.spreadScale);
    const elevation = ((this.cfg.hoodAngleDeg + rng.gauss() * sp.angleDeg * this.spreadScale) * Math.PI) / 180;
    const yaw = ((this.cfg.exit.yawDeg + rng.gauss() * sp.angleDeg * this.spreadScale) * Math.PI) / 180;
    // spin: a ratio of the exit speed (no random draw without a spread, so launchers without a
    // spin setting keep their random stream)
    let backspin = 0;
    let sidespin = 0;
    const spin = this.cfg.spin;
    if (spin) {
      const r = (ELEMENT[this.cfg.element === "pollen" ? "pollen" : "nectarRed"].diaIn * 0.0254) / 2;
      const k = spin.spreadPct ? Math.max(0, 1 + rng.gauss() * (spin.spreadPct / 100) * this.spreadScale) : 1;
      backspin = ((spin.backspinRatio * speed) / r) * k;
      sidespin = (((spin.sidespinRatio ?? 0) * speed) / r) * k;
    }
    // the ball takes energy from the wheel
    this.omega *= 1 - this.cfg.speedDropPerShot;
    const IN = 0.0254;
    return { launcher: this.cfg.name, element: this.cfg.element, speed, surface, elevation, yaw, ex: this.cfg.exit.xIn * IN, ey: this.cfg.exit.yIn * IN, ez: this.cfg.exit.zIn * IN, backspin, sidespin };
  }
}

/**
 * One step of a motor-driven rotor (flywheel, free intake roller): returns the new shaft speed
 * (rad/s, hardware direction). `load` is the inertia on the output shaft besides the motor's own.
 */
export function stepRotor(motor: MotorUnit, load: number, omega: number, battery: number, dt: number): number {
  const tau = motor.torque(omega, battery, dt);
  const w = omega + (tau / (load + motor.spec.reflectedInertia)) * dt;
  motor.integrate(w, dt);
  return w;
}

/** Servo physical position follows the command at the servo's speed (PWM off: stays). */
export function stepServo(s: ServoPort, dt: number): void {
  if (!s.pwmEnabled || s.commanded === null) return;
  const maxStep = dt / Math.max(1e-3, s.fullTravelTime);
  const d = s.commanded - s.actual;
  s.actual += Math.abs(d) <= maxStep ? d : Math.sign(d) * maxStep;
}
