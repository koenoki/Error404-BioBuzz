/** OpMode and LinearOpMode on simulation time. */
import { host } from "./host.ts";
import { Gamepad, HardwareMap } from "./hardware.ts";
import { Telemetry } from "./util.ts";
import { OpModeStopped } from "./host.ts";

export abstract class OpMode {
  hardwareMap!: HardwareMap;
  telemetry!: Telemetry;
  gamepad1: Gamepad = new Gamepad();
  gamepad2: Gamepad = new Gamepad();
  /** Seconds since INIT (updated before each callback, like the SDK's `time` field). */
  time = 0;
  private startTime = 0;
  /** Set by requestOpModeStop(). */
  stopRequestedByCode = false;

  $ctor(): this {
    return this;
  }

  /** Called by the runner after construction, as OpModeManagerImpl does. */
  $attach(): void {
    this.hardwareMap = new HardwareMap();
    this.telemetry = new Telemetry();
    this.resetRuntime();
  }

  init(): void {}
  init_loop(): void {}
  start(): void {}
  loop(): void {}
  stop(): void {}

  getRuntime(): number {
    return host().time() - this.startTime;
  }
  resetRuntime(): void {
    this.startTime = host().time();
  }
  updateTelemetry(t: Telemetry): void {
    t.update();
  }
  requestOpModeStop(): void {
    this.stopRequestedByCode = true;
  }
  terminateOpModeNow(): void {
    throw new OpModeStopped("terminateOpModeNow()");
  }
}

export abstract class LinearOpMode extends OpMode {
  abstract runOpMode(): void;

  waitForStart(): void {
    host().waitForStart();
  }
  opModeIsActive(): boolean {
    const h = host();
    h.noteLoop?.();
    h.charge(h.costs.check);
    return h.started && !h.stopRequested && !this.stopRequestedByCode;
  }
  opModeInInit(): boolean {
    const h = host();
    // an init loop means INIT is done: START comes when the drive team presses it
    h.markInitDone?.();
    h.charge(h.costs.check);
    return !h.started && !h.stopRequested;
  }
  isStarted(): boolean {
    const h = host();
    h.markInitDone?.();
    return h.started;
  }
  isStopRequested(): boolean {
    const h = host();
    h.charge(h.costs.check);
    return h.stopRequested || this.stopRequestedByCode;
  }
  idle(): void {
    const h = host();
    h.charge(h.costs.check);
  }
  sleep(ms: number): void {
    host().sleep(ms / 1000);
  }
}

/** Annotations exist only so imports resolve; the translator reads them statically. */
export const Autonomous = {};
export const TeleOp = {};
export const Disabled = {};
