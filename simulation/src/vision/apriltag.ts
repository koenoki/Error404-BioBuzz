/**
 * The AprilTag 3 detector (tag36h11) and pose estimator, compiled to WebAssembly from the C library
 * (native/apriltag: wrapper.c, build.sh). Synchronous; one instance per thread.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

const WASM_PATH = join(import.meta.dir, "../../native/apriltag/apriltag.wasm");

export interface RawDetection {
  id: number;
  hamming: number;
  decisionMargin: number;
  /** Centre and corners in pixels; corners counter-clockwise from the tag's bottom-left as seen in the image. */
  center: [number, number];
  corners: [number, number][];
  /** Tag pose in the camera frame (x right, y down, z forward); R is row major, t in the tag size's units. */
  R: number[];
  t: [number, number, number];
  poseError: number;
}

export interface DetectOptions {
  /** quad_decimate: 2 is the FTC SDK's default. */
  decimation?: number;
  /** Tag size (black square edge) for pose estimation; 0 skips the pose. */
  tagSize?: number;
  fx?: number;
  fy?: number;
  cx?: number;
  cy?: number;
}

interface Exports {
  memory: WebAssembly.Memory;
  _initialize(): void;
  at_alloc(n: number): number;
  at_free(p: number): void;
  at_init(decimate: number, sigma: number, refine: number, sharpening: number): number;
  at_detect(buf: number, w: number, h: number, stride: number, tagsize: number, fx: number, fy: number, cx: number, cy: number, out: number, max: number): number;
  at_tag_image(id: number, out: number): number;
}

/** WASI imports the library needs: no files, no clock (its timing profile only), no exit. */
function wasiStubs(getMemory: () => WebAssembly.Memory): Record<string, (...a: number[]) => number> {
  const ENOSYS = 52;
  return {
    fd_close: () => 0,
    clock_time_get: (_id, _prec, out) => {
      new DataView(getMemory().buffer).setBigUint64(out, 0n, true);
      return 0;
    },
    fd_fdstat_get: () => ENOSYS,
    fd_fdstat_set_flags: () => ENOSYS,
    fd_prestat_get: () => 8, // EBADF: no preopened directories
    fd_prestat_dir_name: () => 8,
    fd_read: () => ENOSYS,
    fd_seek: () => ENOSYS,
    // debug prints: count the bytes as written and drop them
    fd_write: (_fd, iovs, n, written) => {
      const dv = new DataView(getMemory().buffer);
      let total = 0;
      for (let i = 0; i < n; i++) total += dv.getUint32(iovs + 8 * i + 4, true);
      dv.setUint32(written, total, true);
      return 0;
    },
    path_open: () => ENOSYS,
    proc_exit: (code) => {
      throw new Error(`apriltag: exit(${code})`);
    },
    sched_yield: () => 0,
  };
}

let module: WebAssembly.Module | null = null;

export class AprilTagDetector {
  private ex: Exports;
  private imgPtr = 0;
  private imgCap = 0;
  private outPtr: number;
  private static readonly MAX = 64;
  private decimation = -1;

  constructor() {
    module ??= new WebAssembly.Module(readFileSync(WASM_PATH));
    let mem: WebAssembly.Memory | null = null;
    const inst = new WebAssembly.Instance(module, { wasi_snapshot_preview1: wasiStubs(() => mem!) });
    this.ex = inst.exports as unknown as Exports;
    mem = this.ex.memory;
    this.ex._initialize();
    this.outPtr = this.ex.at_alloc(AprilTagDetector.MAX * 32 * 8);
    this.configure(2);
  }

  private configure(decimation: number): void {
    if (decimation === this.decimation) return;
    // the FTC SDK's settings: sigma 0, refine edges, sharpening 0.25
    this.ex.at_init(decimation, 0, 1, 0.25);
    this.decimation = decimation;
  }

  /** Detects tags in an 8-bit grayscale image (row major, width x height). */
  detect(gray: Uint8Array, width: number, height: number, o: DetectOptions = {}): RawDetection[] {
    this.configure(o.decimation ?? 2);
    const n = width * height;
    if (n > this.imgCap) {
      if (this.imgPtr) this.ex.at_free(this.imgPtr);
      this.imgPtr = this.ex.at_alloc(n);
      this.imgCap = n;
    }
    new Uint8Array(this.ex.memory.buffer, this.imgPtr, n).set(gray.subarray(0, n));
    const k = this.ex.at_detect(this.imgPtr, width, height, width, o.tagSize ?? 0, o.fx ?? 0, o.fy ?? 0, o.cx ?? 0, o.cy ?? 0, this.outPtr, AprilTagDetector.MAX);
    const out = new Float64Array(this.ex.memory.buffer, this.outPtr, k * 32);
    const dets: RawDetection[] = [];
    for (let i = 0; i < k; i++) {
      const d = out.subarray(32 * i, 32 * i + 32);
      dets.push({
        id: d[0]!,
        hamming: d[1]!,
        decisionMargin: d[2]!,
        center: [d[3]!, d[4]!],
        corners: [0, 1, 2, 3].map((j) => [d[5 + 2 * j]!, d[6 + 2 * j]!] as [number, number]),
        R: Array.from(d.subarray(13, 22)),
        t: [d[22]!, d[23]!, d[24]!],
        poseError: d[25]!,
      });
    }
    return dets;
  }

  /** The tag36h11 image of an id: size x size pixels (0 black, 255 white), white outer border included. */
  tagImage(id: number): { size: number; pixels: Uint8Array } {
    const p = this.ex.at_alloc(16 * 16);
    const size = this.ex.at_tag_image(id, p);
    const pixels = new Uint8Array(this.ex.memory.buffer, p, size * size).slice();
    this.ex.at_free(p);
    return { size, pixels };
  }
}

let shared: AprilTagDetector | null = null;
/** A detector shared within this thread. */
export function aprilTagDetector(): AprilTagDetector {
  return (shared ??= new AprilTagDetector());
}
