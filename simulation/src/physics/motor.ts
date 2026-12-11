/**
 * DC gearmotor model and REV hub motor-controller firmware.
 *
 * Motor: linear torque-speed curve from datasheet stall torque and free speed at 12 V, scaled by
 * the applied voltage (duty x battery voltage), with back-EMF, a little gearbox friction, and
 * current draw. Quantities are at the gearbox output shaft.
 *
 * Firmware: RUN_WITHOUT_ENCODER (open-loop duty), RUN_USING_ENCODER (velocity PIDF in ticks/s,
 * output scaled by 32767 like the hub), RUN_TO_POSITION (P on position -> velocity target,
 * limited by |power| x max speed), STOP_AND_RESET_ENCODER, zero-power BRAKE (windings shorted)
 * vs FLOAT (open). Follows Springphy-AI/ftc-sim's MotorUnit (MIT) behavior.
 */
import type { MotorPort } from "../sdk/ports.ts";

export interface MotorSpec {
  name: string;
  /** Encoder counts per output revolution. */
  ticksPerRev: number;
  freeRpm: number;
  stallTorqueNm: number;
  stallCurrentA: number;
  freeCurrentA: number;
  /** Rotor inertia reflected to the output shaft, kg m^2. */
  reflectedInertia: number;
}

const GOBILDA_ROTOR = 3.4e-6;

function gobilda(rpm: number, ticks: number, gearing: number, stallKgCm: number): MotorSpec {
  return {
    name: `goBILDA 5203 ${rpm}rpm`,
    ticksPerRev: ticks,
    freeRpm: rpm,
    stallTorqueNm: stallKgCm * 0.0980665,
    stallCurrentA: 9.2,
    freeCurrentA: 0.25,
    reflectedInertia: GOBILDA_ROTOR * gearing * gearing,
  };
}

/** goBILDA and REV datasheet values (12 V), as catalogued by ftc-sim's MotorModels. */
export const MOTORS: Record<string, MotorSpec> = Object.fromEntries(
  [
    gobilda(6000, 28, 1, 1.47),
    gobilda(1620, 103.8, 3.7, 5.4),
    gobilda(1150, 145.1, 5.2, 7.9),
    gobilda(435, 384.5, 13.7, 18.7),
    gobilda(312, 537.7, 19.2, 24.3),
    gobilda(223, 751.8, 26.9, 33.9),
    gobilda(117, 1425.1, 50.9, 68.4),
    { name: "REV HD Hex 20:1", ticksPerRev: 560, freeRpm: 300, stallTorqueNm: 0.105 * 20 * 0.9, stallCurrentA: 8.5, freeCurrentA: 0.3, reflectedInertia: 3e-6 * 400 },
    { name: "REV HD Hex 40:1", ticksPerRev: 1120, freeRpm: 150, stallTorqueNm: 0.105 * 40 * 0.9, stallCurrentA: 8.5, freeCurrentA: 0.3, reflectedInertia: 3e-6 * 1600 },
    { name: "REV Core Hex", ticksPerRev: 288, freeRpm: 125, stallTorqueNm: 3.2, stallCurrentA: 4.4, freeCurrentA: 0.18, reflectedInertia: 2e-6 * 72 * 72 },
  ].map((s) => [s.name, s]),
);

export function motorSpec(name: string): MotorSpec {
  const s = MOTORS[name];
  if (!s) throw new Error(`unknown motor model "${name}"; known: ${Object.keys(MOTORS).join(", ")}`);
  return s;
}

/**
 * Multipliers on the datasheet model: robot calibration (system identification) times scenario
 * variation. frictionScale multiplies the gearbox friction (default 1).
 */
export interface MotorVariation {
  torqueScale: number;
  speedScale: number;
  frictionScale?: number;
}

const NOMINAL_V = 12;
/** The hub's PIDF integral/derivative terms are per control cycle (~50 ms). */
const CONTROL_CYCLE = 0.05;

export class MotorUnit {
  /** Output shaft angle (rad) and speed (rad/s), in the hardware's positive direction. */
  angle = 0;
  omega = 0;
  private integral = 0;
  private lastError = 0;
  private seenGeneration = -1;
  /** Current drawn from the battery (A). */
  batteryCurrent = 0;
  /** Velocity estimate as the hub reports it (ticks/s), filtered like the hub's window. */
  private measuredTps = 0;

  constructor(
    readonly port: MotorPort,
    readonly spec: MotorSpec,
    readonly variation: MotorVariation = { torqueScale: 1, speedScale: 1 },
  ) {}

  get ticksPerRad(): number {
    return this.spec.ticksPerRev / (2 * Math.PI);
  }

  /**
   * Torque at the output shaft (N m) for the present speed, running the firmware.
   * Returns NaN-free numbers; FLOAT returns only friction.
   */
  torque(omega: number, battery: number, dt: number): number {
    const duty = this.firmware(omega, dt);
    const stall = this.spec.stallTorqueNm * this.variation.torqueScale;
    const free = ((this.spec.freeRpm * 2 * Math.PI) / 60) * this.variation.speedScale;
    let tau: number;
    let current = 0;
    if (duty === null) {
      tau = 0; // coasting: windings open
      this.port.appliedDuty = 0;
      this.batteryCurrent = 0;
    } else {
      const d = Math.max(-1, Math.min(1, duty));
      const v = d * battery;
      tau = stall * (v / NOMINAL_V) - (stall / free) * omega;
      const winding = this.spec.stallCurrentA * (v / NOMINAL_V - omega / free);
      current = Math.abs(winding) + (v !== 0 ? this.spec.freeCurrentA : 0);
      this.batteryCurrent = d * winding + (v !== 0 ? Math.abs(d) * this.spec.freeCurrentA : 0);
      this.port.appliedDuty = d;
    }
    // gearbox friction: viscous plus smoothed Coulomb, from the nominal datasheet torque/speed
    const fs = this.variation.frictionScale ?? 1;
    const stall0 = this.spec.stallTorqueNm;
    const free0 = (this.spec.freeRpm * 2 * Math.PI) / 60;
    tau -= fs * (0.01 * (stall0 / free0) * omega + 0.01 * stall0 * Math.tanh(omega / 0.5));
    this.port.current = current;
    return tau;
  }

  /** Advances the encoder after physics produced the new shaft speed. */
  integrate(omega: number, dt: number): void {
    this.omega = omega;
    this.angle += omega * dt;
    this.port.rawTicks = this.angle * this.ticksPerRad;
    // the hub measures velocity from encoder counts over a short window; model as a 20 ms low-pass
    const tps = omega * this.ticksPerRad;
    const a = Math.min(1, dt / 0.02);
    this.measuredTps += (tps - this.measuredTps) * a;
    this.port.velocityTps = Math.round(this.measuredTps);
  }

  /** Duty in [-1,1], or null to coast. */
  private firmware(omega: number, dt: number): number | null {
    const p = this.port;
    if (p.modeGeneration !== this.seenGeneration) {
      this.seenGeneration = p.modeGeneration;
      this.integral = 0;
      this.lastError = 0;
    }
    if (!p.enabled) return null;
    const maxTps = ((p.maxRpm * p.ticksPerRev) / 60) * 0.85;
    const measured = omega * this.ticksPerRad;
    switch (p.mode) {
      case "STOP_AND_RESET_ENCODER":
        return this.zero();
      case "RUN_TO_POSITION": {
        if (!p.targetPositionSet) return this.zero();
        const limit = p.velocityCommand ? Math.abs(p.velocityTarget) : Math.abs(p.power) * maxTps;
        if (limit === 0) return this.zero();
        const pos = Math.round(p.rawTicks - p.encoderOffset);
        const err = p.targetPosition - pos;
        const target = Math.max(-limit, Math.min(limit, p.positionPidf.p * err));
        return this.pidf(target, measured, dt);
      }
      case "RUN_USING_ENCODER": {
        if (!p.velocityCommand && p.power === 0) return this.zero();
        const target = p.velocityCommand ? p.velocityTarget : p.power * maxTps;
        return this.pidf(target, measured, dt);
      }
      default:
        return p.power === 0 ? this.zero() : p.power;
    }
  }

  private zero(): number | null {
    this.integral = 0;
    return this.port.zeroPower === "FLOAT" ? null : 0;
  }

  private pidf(target: number, measured: number, dt: number): number {
    const k = this.port.velocityPidf;
    const err = target - measured;
    const cycles = dt / CONTROL_CYCLE;
    const deriv = (err - this.lastError) / Math.max(cycles, 1e-9);
    this.lastError = err;
    const base = k.p * err + k.i * this.integral + k.d * deriv + k.f * target;
    const saturated = Math.abs(base) >= 32767 && Math.sign(base) === Math.sign(err);
    if (!saturated) this.integral += err * cycles;
    if (k.i > 0) this.integral = Math.max(-0.5 * 32767 / k.i, Math.min(0.5 * 32767 / k.i, this.integral));
    const out = k.p * err + k.i * this.integral + k.d * deriv + k.f * target;
    return Math.max(-1, Math.min(1, out / 32767));
  }
}

/** Battery: open-circuit voltage minus I*R sag, low-passed like the hub's measurement. */
export class Battery {
  voltage: number;
  constructor(
    public openCircuit: number,
    public internalOhm: number,
    public baseLoadA = 0.6,
  ) {
    this.voltage = openCircuit;
  }
  update(totalCurrentA: number, dt: number): void {
    const target = this.openCircuit - (totalCurrentA + this.baseLoadA) * this.internalOhm;
    const a = Math.min(1, dt / 0.01);
    this.voltage += (Math.max(6, target) - this.voltage) * a;
  }
}
