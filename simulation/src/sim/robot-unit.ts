/**
 * One robot on the field: its body, drivetrain, motors, servos, launchers, sensors and hardware
 * ports, built from its robot config. The match (`Simulation`) holds one per robot: ours (run by
 * the OpMode's code through the simulated SDK) and, in TELEOP practice, alliance partner and
 * opponent robots run by the simulator's own drivers (src/sim/bots/). Every robot uses the same
 * physics: the same mecanum drive, motor and battery models, launcher, intake and Rapier body.
 */
import { PhysicsWorld, yawOf, RAPIER } from "../physics/world.ts";
import { Battery, MotorUnit, motorSpec } from "../physics/motor.ts";
import type { MecanumDrive, WheelState } from "../physics/drivetrain.ts";
import { buildDrive, motorScales, yawInertiaOf } from "../physics/robot-model.ts";
import type { RobotConfig, CameraConfig, QueueSensorConfig } from "../robot/config.ts";
import { newHub, newMotorPort, newServoPort, type CameraPort, type DevicePort, type DistancePort, type Hub, type ImuPort, type MotorPort, type PinpointPort, type ServoPort } from "../sdk/ports.ts";
import { Launcher, stepServo } from "../mechanisms/launcher.ts";
import { m, type Alliance } from "../field/spec.ts";
import type { FaithfulCamera } from "../vision/faithful.ts";
import type { Track } from "../replay/format.ts";

/** What a robot's build takes from the scenario (ours: the scenario's; other robots: nominal). */
export interface UnitConditions {
  batteryV: number;
  frictionScale: number;
  motorVariation: Record<string, { torqueScale: number; speedScale: number }>;
  launcherSpreadScale: number;
  launcherEfficiencyScale: number;
}

export interface UnitCamera {
  cfg: CameraConfig;
  port: CameraPort;
  nextFrame: number;
  pending: { publishAt: number; dets: any[]; t: number }[];
  faithful: FaithfulCamera | null;
  nextRecordedImage: number;
}

export class RobotUnit {
  readonly body: RAPIER.RigidBody;
  readonly drive: MecanumDrive;
  readonly wheels: WheelState[];
  readonly battery: Battery;
  readonly hubs = new Map<string, Hub>();
  /** The robot's hardware map: device name -> port. */
  readonly ports = new Map<string, DevicePort>();
  readonly motorUnits = new Map<string, MotorUnit>();
  readonly launchers: Launcher[] = [];
  readonly freeMotors: { unit: MotorUnit; omega: number; inertia: number }[] = [];
  readonly servos: ServoPort[] = [];
  readonly imu: ImuPort | null = null;
  readonly pinpoint: { port: PinpointPort; est: { x: number; y: number; h: number }; prev: { x: number; y: number; h: number } } | null = null;
  readonly cameras: UnitCamera[] = [];
  readonly queueSensors: { cfg: QueueSensorConfig; port: DistancePort; next: number }[] = [];
  /** Elements in the intake's capture zone and for how long (s), by element id. */
  readonly capturing = new Map<number, number>();
  /** Seconds the intake has been running out since it last pushed an element out. */
  outtakeSince = 0;
  /** Seconds the FLOWER placer arm has been deployed since it last placed. */
  placerSince = 0;
  /** Replay track of the body. */
  readonly track: Track = { t: [], p: [] };

  constructor(
    /** 0 = our robot (the OpMode's); 1.. = the other robots. */
    readonly index: number,
    readonly cfg: RobotConfig,
    readonly alliance: Alliance,
    /** Replay object id and a label for the viewer ("robot" for ours). */
    readonly id: string,
    readonly label: string,
    physics: PhysicsWorld,
    cond: UnitConditions,
    readonly start: { x: number; y: number; h: number },
  ) {
    const r = cfg;
    this.battery = new Battery(cond.batteryV, r.battery.internalOhm);
    for (const [name, h] of Object.entries(r.hubs)) {
      const hub = newHub(name, h.transactionMs / 1000);
      this.hubs.set(name, hub);
      // each hub is also a LynxModule / voltage sensor in the hardware map
      this.ports.set(name === "control" ? "Control Hub" : name === "expansion" ? "Expansion Hub 2" : name, { kind: "voltage", name, hub });
    }
    const hub = (n: string) => this.hubs.get(n)!;
    const variation = (name: string) => cond.motorVariation[name];

    // drivetrain
    const built = buildDrive(
      r,
      (key, name, ticks, rpm) => {
        const w = r.drivetrain.wheels[key];
        const port = newMotorPort(name, hub(w.hub), w.port, ticks, rpm);
        this.ports.set(name, port);
        return port;
      },
      variation,
      cond.frictionScale,
    );
    this.drive = built.drive;
    this.wheels = built.wheels;
    for (const w of this.wheels) this.motorUnits.set(w.motor.port.name, w.motor);

    // other motors
    const launcherMotors = new Set((r.launchers ?? []).map((l) => l.motor.name));
    for (const mc of r.motors ?? []) {
      const ms = motorSpec(mc.model);
      const port = newMotorPort(mc.name, hub(mc.hub), mc.port, ms.ticksPerRev, ms.freeRpm);
      this.ports.set(mc.name, port);
      const unit = new MotorUnit(port, ms, motorScales(mc.calib, variation(mc.name)));
      this.motorUnits.set(mc.name, unit);
      if (!launcherMotors.has(mc.name)) this.freeMotors.push({ unit, omega: 0, inertia: 2e-4 + ms.reflectedInertia });
    }
    for (const s of r.servos ?? []) {
      const port = newServoPort(s.name, hub(s.hub), s.port, s.fullTravelS, 0.5);
      this.ports.set(s.name, port);
      this.servos.push(port);
    }
    for (const c of r.crservos ?? []) this.ports.set(c.name, { kind: "crservo", name: c.name, hub: hub(c.hub), port: c.port, power: 0 });
    for (const d of r.digital ?? []) this.ports.set(d.name, { kind: "digital", name: d.name, hub: hub(d.hub), mode: "INPUT", state: false });
    for (const q of r.queueSensors ?? []) {
      const port: DistancePort = { kind: "distance", name: q.name, hub: hub(q.hub), distanceMm: q.emptyIn * 25.4 };
      this.ports.set(q.name, port);
      this.queueSensors.push({ cfg: q, port, next: 0 });
    }
    for (const l of r.launchers ?? []) {
      const gate = this.ports.get(l.gate.servo.name) as ServoPort;
      // gates start where the robot was set up: assume closed (first value of the closed side)
      this.launchers.push(new Launcher(l, this.motorUnits.get(l.motor.name)!, gate, cond.launcherSpreadScale, cond.launcherEfficiencyScale));
    }
    if (r.imu) {
      this.imu = { kind: "imu", name: r.imu.name, hub: hub(r.imu.hub), yaw: 0, pitch: 0, roll: 0, yawRate: 0, yawZero: 0, drift: 0, initialized: false };
      this.ports.set(r.imu.name, this.imu);
    }
    if (r.pinpoint) {
      const pp: PinpointPort = {
        kind: "pinpoint", name: r.pinpoint.name, hub: hub(r.pinpoint.hub), x: 0, y: 0, h: 0, vx: 0, vy: 0, vh: 0, encX: 0, encY: 0,
        offsetX: 0, offsetY: 0, ticksPerMm: 19.89436789, dirX: 1, dirY: 1, yawScalar: 1, pendingSet: null, pendingReset: false, status: "READY",
      };
      this.ports.set(pp.name, pp);
      this.pinpoint = { port: pp, est: { x: 0, y: 0, h: 0 }, prev: { x: 0, y: 0, h: 0 } };
    }
    for (const c of r.cameras ?? []) {
      const port: CameraPort = { kind: "camera", name: c.name, width: c.width, height: c.height, streaming: false, detections: [], frameSeq: 0, consumedSeq: 0, aprilTagEnabled: false, framePeriod: 1 / c.fps };
      this.ports.set(c.name, port);
      this.cameras.push({ cfg: c, port, nextFrame: 0, pending: [], faithful: null, nextRecordedImage: 0 });
    }

    // body at the start pose
    const prisms = r.shape?.prisms.map((p) => ({ zLo: m(p.zLoIn), zHi: m(p.zHiIn), poly: p.polyIn.map(([x, y]) => [m(x), m(y)] as [number, number]) }));
    this.body = physics.addRobot(start.x, start.y, start.h, m(r.lengthIn), m(r.widthIn), m(r.heightIn), r.massKg, yawInertiaOf(r), prisms);
    if (this.imu) this.imu.yaw = 0; // the IMU's yaw is relative to its power-on orientation
  }

  /** Servos, drivetrain, flywheels and other motors, and the battery for one physics step (before Rapier's step). */
  stepActuators(h: number, driveSubsteps: number): void {
    for (const s of this.servos) stepServo(s, h);
    // drivetrain (robot frame)
    const body = this.body;
    const lv = body.linvel();
    const yaw = yawOf(body.rotation());
    const c = Math.cos(yaw);
    const s = Math.sin(yaw);
    const v = { vx: c * lv.x + s * lv.y, vy: -s * lv.x + c * lv.y, w: body.angvel().z };
    for (let k = 0; k < driveSubsteps; k++) this.drive.step(v, this.battery.voltage, h / driveSubsteps);
    body.setLinvel({ x: c * v.vx - s * v.vy, y: s * v.vx + c * v.vy, z: 0 }, true);
    body.setAngvel({ x: 0, y: 0, z: v.w }, true);

    // other rotors
    for (const l of this.launchers) l.stepRotor(this.battery.voltage, h);
    for (const fm of this.freeMotors) {
      const tau = fm.unit.torque(fm.omega, this.battery.voltage, h);
      fm.omega += (tau / fm.inertia) * h;
      fm.unit.integrate(fm.omega, h);
    }
    let current = 0;
    for (const u of this.motorUnits.values()) current += u.batteryCurrent;
    this.battery.update(Math.max(0, current), h);
    for (const hub of this.hubs.values()) hub.voltage = this.battery.voltage;
  }

  /** Motors and continuous servos to zero power (the SDK's stop, or the end of a period). */
  stopActuators(): void {
    for (const p of this.ports.values()) {
      if (p.kind === "motor") {
        p.power = 0;
        p.velocityCommand = false;
        p.velocityTarget = 0;
      } else if (p.kind === "crservo") p.power = 0;
    }
  }

  /** True pose (m, rad). */
  pose(): { x: number; y: number; h: number } {
    const p = this.body.translation();
    return { x: p.x, y: p.y, h: yawOf(this.body.rotation()) };
  }

  motorPort(name: string): MotorPort | undefined {
    const p = this.ports.get(name);
    return p?.kind === "motor" ? p : undefined;
  }

  servoPort(name: string): ServoPort | undefined {
    const p = this.ports.get(name);
    return p?.kind === "servo" ? p : undefined;
  }
}
