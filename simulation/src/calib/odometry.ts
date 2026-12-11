/**
 * Dead reckoning from drive-wheel encoders (mecanum forward kinematics), with the IMU's heading when
 * there is one. Applied identically to real and simulated logs so their paths compare like with
 * like. Wheel odometry over-reads when wheels slip (hard acceleration, strafing), which is why a
 * Pinpoint, when present, is the better reference for the real path.
 */
import { motorSpec } from "../physics/motor.ts";
import { wheelPositions, type RobotConfig } from "../robot/config.ts";

export interface Path2 {
  x: Float64Array;
  y: Float64Array;
  h: Float64Array;
}

const ORDER = ["leftFront", "rightFront", "leftBack", "rightBack"] as const;

/**
 * `pos`: encoder ticks per wheel in log order (LF, RF, LB, RB), each in its motor's direction.
 * `yaw`: unwrapped heading (rad) or null to use the wheels' turning estimate.
 * The path starts at (0, 0, heading 0) in the robot's starting frame.
 */
export function wheelOdometry(robot: RobotConfig, pos: ArrayLike<number>[], yaw: ArrayLike<number> | null): Path2 {
  const spec = motorSpec(robot.drivetrain.motorModel);
  const R = robot.drivetrain.wheelRadiusIn * 0.0254;
  const perTick = (2 * Math.PI * R) / spec.ticksPerRev;
  const wp = wheelPositions(robot);
  const lx = (Math.abs(wp.leftFront.x) + Math.abs(wp.leftBack.x) + Math.abs(wp.rightFront.x) + Math.abs(wp.rightBack.x)) / 4;
  const ly = (Math.abs(wp.leftFront.y) + Math.abs(wp.leftBack.y) + Math.abs(wp.rightFront.y) + Math.abs(wp.rightBack.y)) / 4;
  const sign = ORDER.map((k) => robot.drivetrain.wheels[k].forwardSign);
  const n = pos[0]!.length;
  const out: Path2 = { x: new Float64Array(n), y: new Float64Array(n), h: new Float64Array(n) };
  let x = 0;
  let y = 0;
  let h = 0;
  for (let i = 1; i < n; i++) {
    const d = [0, 1, 2, 3].map((k) => sign[k]! * (pos[k]![i]! - pos[k]![i - 1]!) * perTick);
    const [lf, rf, lb, rb] = d as [number, number, number, number];
    const dx = (lf + rf + lb + rb) / 4;
    const dy = (-lf + rf + lb - rb) / 4;
    const dh = yaw ? yaw[i]! - yaw[i - 1]! : (-lf + rf - lb + rb) / (4 * (lx + ly));
    const mid = h + dh / 2;
    x += Math.cos(mid) * dx - Math.sin(mid) * dy;
    y += Math.sin(mid) * dx + Math.cos(mid) * dy;
    h += dh;
    out.x[i] = x;
    out.y[i] = y;
    out.h[i] = h;
  }
  return out;
}

/** Unwraps an angle series (rad) so it is continuous. */
export function unwrap(a: ArrayLike<number>): Float64Array {
  const out = new Float64Array(a.length);
  let off = 0;
  for (let i = 0; i < a.length; i++) {
    if (i > 0) {
      const d = a[i]! - a[i - 1]!;
      if (d > Math.PI) off -= 2 * Math.PI;
      else if (d < -Math.PI) off += 2 * Math.PI;
    }
    out[i] = a[i]! + off;
  }
  return out;
}

/** Displacement from row i to row j, expressed in the robot frame at row i (forward, left, turn). */
export function relativeMotion(p: Path2, i: number, j: number): { dx: number; dy: number; dh: number } {
  const ex = p.x[j]! - p.x[i]!;
  const ey = p.y[j]! - p.y[i]!;
  const c = Math.cos(p.h[i]!);
  const s = Math.sin(p.h[i]!);
  return { dx: c * ex + s * ey, dy: -s * ex + c * ey, dh: p.h[j]! - p.h[i]! };
}
