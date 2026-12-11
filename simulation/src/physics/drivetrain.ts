/**
 * Mecanum drivetrain: motor torque -> wheel spin -> roller traction -> chassis force.
 *
 * Each mecanum wheel transmits force only along its roller-normal direction n_i (45 deg to the
 * wheel axis); along the roller axis it rolls freely (small viscous drag). With +x forward and
 * +y left and rollers in the usual X pattern seen from above:
 *     n_LF = n_RB = (1, -1)/sqrt2,   n_RF = n_LB = (1, 1)/sqrt2
 * Slip u_i = v_contact . n_i - (omega_i R)/sqrt2. Traction F_i = -mu N tanh(u_i / u0) n_i, and the
 * reaction torque on the wheel is +mu N tanh(u_i/u0) R / sqrt2. This reproduces standard mecanum
 * inverse kinematics when there is no slip (LF = vx - vy - (lx+ly)w, etc.).
 *
 * The integration is explicit at the drivetrain substep (default 0.5 ms), well inside the
 * stability limit for FTC-scale wheel inertia and traction stiffness.
 */
import type { MotorUnit } from "./motor.ts";

export interface WheelState {
  key: "leftFront" | "rightFront" | "leftBack" | "rightBack";
  /** Contact position in the robot frame (m). */
  x: number;
  y: number;
  /** Roller-normal direction sign: n = (1, s)/sqrt2. */
  s: number;
  forwardSign: number;
  motor: MotorUnit;
  /** Wheel angular speed (rad/s), positive = rolling the robot forward. */
  omega: number;
  /** Wheel rotation angle (rad), same sign convention. */
  angle: number;
}

export interface DriveParams {
  mass: number;
  yawInertia: number;
  wheelRadius: number;
  /** Wheel + reflected motor inertia at the wheel (kg m^2). */
  wheelInertia: number;
  friction: number;
  slipSpeed: number;
  rollerDrag: number;
  gravity: number;
  /** Rolling resistance (fraction of normal force) along the wheel direction. */
  rollingResistance: number;
}

export interface Planar {
  /** Robot-frame velocity (m/s) and yaw rate (rad/s). */
  vx: number;
  vy: number;
  w: number;
}

const S2 = Math.SQRT1_2;

export class MecanumDrive {
  constructor(
    readonly wheels: WheelState[],
    readonly p: DriveParams,
  ) {}

  /**
   * Advances wheels and the planar chassis velocity by dt (robot frame), given battery voltage.
   * Returns the force (robot frame) and torque applied to the chassis, averaged over dt.
   * `external` is an extra robot-frame acceleration applied this substep (unused: collisions are
   * handled by the rigid-body solver).
   */
  step(v: Planar, battery: number, dt: number): { fx: number; fy: number; tau: number } {
    const { mass, yawInertia, wheelRadius: R, wheelInertia, friction, slipSpeed, rollerDrag, gravity, rollingResistance } = this.p;
    const N = (mass * gravity) / this.wheels.length;
    const fmax = friction * N;
    let fx = 0;
    let fy = 0;
    let tau = 0;
    for (const wh of this.wheels) {
      // contact point velocity, robot frame
      const cvx = v.vx - v.w * wh.y;
      const cvy = v.vy + v.w * wh.x;
      // traction along the roller normal
      const vn = (cvx + wh.s * cvy) * S2;
      const slip = vn - wh.omega * R * S2;
      const ft = -fmax * Math.tanh(slip / slipSpeed);
      // free roller direction r = (-s, 1)/sqrt2 (perpendicular to n): small drag
      const vr = (-wh.s * cvx + cvy) * S2;
      const fr = -rollerDrag * vr;
      // rolling resistance opposes wheel rotation (and the robot's motion along x)
      const frr = -rollingResistance * N * Math.tanh(wh.omega * R / 0.02);
      const wfx = ft * S2 + fr * -wh.s * S2 + frr;
      const wfy = ft * wh.s * S2 + fr * S2;
      fx += wfx;
      fy += wfy;
      tau += wh.x * wfy - wh.y * wfx;
      // wheel: motor torque (motor's own direction) minus ground reaction
      const motorOmega = wh.omega * wh.forwardSign;
      const motorTau = wh.motor.torque(motorOmega, battery, dt) * wh.forwardSign;
      const groundTau = -ft * S2 * R + frr * R; // reaction of traction and rolling resistance on the wheel
      const alpha = (motorTau + groundTau) / wheelInertia;
      wh.omega += alpha * dt;
      wh.angle += wh.omega * dt;
      wh.motor.integrate(wh.omega * wh.forwardSign, dt);
    }
    v.vx += (fx / mass) * dt;
    v.vy += (fy / mass) * dt;
    v.w += (tau / yawInertia) * dt;
    return { fx, fy, tau };
  }
}

/** Roller-normal sign for a wheel position (X pattern seen from above). */
export function rollerSign(key: WheelState["key"]): number {
  return key === "leftFront" || key === "rightBack" ? -1 : 1;
}
