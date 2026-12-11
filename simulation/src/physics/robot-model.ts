/**
 * Builds the robot's physical models from its config, shared by the full simulation and the
 * system-identification playback (src/calib), so a fitted parameter means the same thing in both.
 */
import { MotorUnit, motorSpec, type MotorVariation } from "./motor.ts";
import { MecanumDrive, rollerSign, type DriveParams, type WheelState } from "./drivetrain.ts";
import { wheelPositions, type MotorCalib, type RobotConfig } from "../robot/config.ts";
import type { MotorPort } from "../sdk/ports.ts";
import { m } from "../field/spec.ts";

export const WHEEL_KEYS = ["leftFront", "rightFront", "leftBack", "rightBack"] as const;
export type WheelKey = (typeof WHEEL_KEYS)[number];

export const DEFAULT_ROLLING_RESISTANCE = 0.015;

/** Calibration x scenario variation for one motor. */
export function motorScales(calib: MotorCalib | undefined, variation?: { torqueScale: number; speedScale: number }): MotorVariation {
  return {
    torqueScale: (calib?.torqueScale ?? 1) * (variation?.torqueScale ?? 1),
    speedScale: (calib?.speedScale ?? 1) * (variation?.speedScale ?? 1),
    frictionScale: calib?.frictionScale ?? 1,
  };
}

/** Calibration of a non-drive motor (motors[].calib). */
export function motorCalib(robot: RobotConfig, name: string): MotorCalib | undefined {
  return robot.motors?.find((mc) => mc.name === name)?.calib;
}

/** Yaw moment of inertia: configured, or a uniform box of the robot's footprint. */
export function yawInertiaOf(robot: RobotConfig): number {
  const L = m(robot.lengthIn);
  const W = m(robot.widthIn);
  return robot.yawInertia ?? (robot.massKg * (L * L + W * W)) / 12;
}

export function driveParams(robot: RobotConfig, frictionScale = 1): DriveParams {
  const dt = robot.drivetrain;
  return {
    mass: robot.massKg,
    yawInertia: yawInertiaOf(robot),
    wheelRadius: m(dt.wheelRadiusIn),
    wheelInertia: dt.wheelInertia + motorSpec(dt.motorModel).reflectedInertia,
    friction: dt.friction * frictionScale,
    slipSpeed: dt.slipSpeed,
    rollerDrag: dt.rollerDrag,
    gravity: 9.81,
    rollingResistance: dt.rollingResistance ?? DEFAULT_ROLLING_RESISTANCE,
  };
}

/**
 * The four drive wheels with their motor units. `port(key, name, spec)` supplies the motor port
 * (the simulation registers it in the hardware map; playback keeps it private).
 */
export function buildDrive(
  robot: RobotConfig,
  port: (key: WheelKey, name: string, ticksPerRev: number, freeRpm: number) => MotorPort,
  variation: (name: string) => { torqueScale: number; speedScale: number } | undefined = () => undefined,
  frictionScale = 1,
): { drive: MecanumDrive; wheels: WheelState[] } {
  const dt = robot.drivetrain;
  const spec = motorSpec(dt.motorModel);
  const pos = wheelPositions(robot);
  const wheels: WheelState[] = [];
  for (const key of WHEEL_KEYS) {
    const w = dt.wheels[key];
    const unit = new MotorUnit(port(key, w.name, spec.ticksPerRev, spec.freeRpm), spec, motorScales(dt.calib, variation(w.name)));
    wheels.push({ key, x: pos[key].x, y: pos[key].y, s: rollerSign(key), forwardSign: w.forwardSign, motor: unit, omega: 0, angle: 0 });
  }
  return { drive: new MecanumDrive(wheels, driveParams(robot, frictionScale)), wheels };
}
