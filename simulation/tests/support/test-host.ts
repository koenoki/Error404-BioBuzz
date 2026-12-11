/** A Host with no physics: time advances only by charges. For translator and SDK unit tests. */
import { VirtualFiles, type Host, type CostModel, type TelemetryFrame } from "../../src/sdk/host.ts";
import type { DevicePort } from "../../src/sdk/ports.ts";
import { Rng } from "../../src/sim/rng.ts";

export class TestHost implements Host {
  t = 0;
  startAt = 0;
  stopAt = Infinity;
  out: string[] = [];
  frames: TelemetryFrame[] = [];
  ports = new Map<string, DevicePort>();
  readonly files = new VirtualFiles();
  private rng = new Rng(1);
  readonly costs: CostModel = { loop: 1e-6, check: 1e-5, telemetry: 1e-4 };
  time(): number {
    return this.t;
  }
  charge(s: number): void {
    this.t += s;
  }
  get started(): boolean {
    return this.t >= this.startAt;
  }
  get stopRequested(): boolean {
    return this.t >= this.stopAt;
  }
  waitForStart(): void {
    if (this.t < this.startAt) this.t = this.startAt;
  }
  sleep(s: number): void {
    this.t += s;
  }
  device(name: string): DevicePort | undefined {
    return this.ports.get(name);
  }
  devices(): Iterable<[string, DevicePort]> {
    return this.ports.entries();
  }
  telemetry(f: TelemetryFrame): void {
    this.frames.push(f);
  }
  log(level: string, msg: string): void {
    this.out.push(level === "OUT" ? msg : `[${level}] ${msg}`);
  }
  random(): number {
    return this.rng.next();
  }
}
