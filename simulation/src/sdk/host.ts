/**
 * The simulated SDK's connection to the simulator.
 *
 * Time model: translated OpMode code runs synchronously. Every SDK call that would take time on
 * the robot (a hub transaction, sleep, waitForStart) calls `charge()`, which advances the
 * OpMode's clock; the simulator steps physics until it catches up. Loops therefore run at the
 * rate the real hub I/O allows, with no threads or coroutines, and runs are deterministic.
 */
import { SimSignal } from "../translator/runtime.ts";
import type { DevicePort } from "./ports.ts";

export interface TelemetryFrame {
  t: number;
  lines: string[];
}

export interface Host {
  /** OpMode clock, seconds since INIT was pressed. */
  time(): number;
  /** Spend `seconds` of robot time (bus transaction, CPU). Steps the simulation. */
  charge(seconds: number): void;
  /** Blocks (in sim time) until START, or returns at once if already started or stopping. */
  waitForStart(): void;
  /** Sleeps; returns early if stop is requested. */
  sleep(seconds: number): void;
  readonly started: boolean;
  readonly stopRequested: boolean;
  /** Devices by configured name. */
  device(name: string): DevicePort | undefined;
  devices(): Iterable<[string, DevicePort]>;
  /** Driver Station telemetry sink. */
  telemetry(frame: TelemetryFrame): void;
  /** Robot log (RobotLog, System.out). */
  log(level: string, msg: string): void;
  /** Seeded random numbers for code that asks (Math.random, java.util.Random). */
  random(): number;
  /** Cost model, seconds. */
  readonly costs: CostModel;
  /**
   * The OpMode's INIT code is done and it waits for START in its own loop (opModeInInit(),
   * isStarted()): the drive team presses START a scenario-dependent time later. Idempotent.
   */
  markInitDone?(): void;
  /** Counts main-loop iterations (loop-rate metric): opModeIsActive() calls, or loop() calls. */
  noteLoop?(): void;
  /** Robot file system (java.io): files the OpMode wrote, by absolute path. */
  readonly files: VirtualFiles;
}

/** In-memory robot file system. Directories exist implicitly once created or written into. */
export class VirtualFiles {
  readonly files = new Map<string, string>();
  readonly dirs = new Set<string>(["/", "/sdcard", "/sdcard/FIRST"]);
  write(path: string, text: string, append: boolean): void {
    this.files.set(path, (append ? (this.files.get(path) ?? "") : "") + text);
    this.mkdirs(parentOf(path));
  }
  mkdirs(path: string): void {
    for (let p = path; p && p !== "/" && !this.dirs.has(p); p = parentOf(p)) this.dirs.add(p);
  }
  exists(path: string): boolean {
    return this.files.has(path) || this.dirs.has(path);
  }
  isDirectory(path: string): boolean {
    return this.dirs.has(path);
  }
}

export function parentOf(path: string): string {
  const i = path.replace(/\/+$/, "").lastIndexOf("/");
  return i <= 0 ? "/" : path.slice(0, i);
}

export interface CostModel {
  /** One loop iteration of pure robot code (CPU). */
  loop: number;
  /** opModeIsActive(), isStopRequested() and similar checks. */
  check: number;
  /** telemetry.update() */
  telemetry: number;
}

let current: Host | null = null;

export function setHost(h: Host | null): void {
  current = h;
}

export function host(): Host {
  if (!current) throw new Error("simulated SDK used outside a simulation");
  return current;
}

/**
 * Called by translated code at the top of every loop body. Outside a match (a static initializer
 * run when its class is first loaded, e.g. Pedro configs in pedro/Constants.java) it costs nothing.
 */
export function $loop(): void {
  const h = current;
  if (h) h.charge(h.costs.loop);
}

/** Thrown to unwind OpMode code when the simulator stops it. Cannot be caught by robot code. */
export class OpModeStopped extends SimSignal {}
