/**
 * org.firstinspires.ftc.vision: VisionPortal and AprilTagProcessor over the simulated camera.
 *
 * The simulator publishes per-frame tag detections (fast mode: geometry + noise; faithful mode:
 * rendered frames through a detector) to the camera port; getDetections() returns the latest.
 *
 * AprilTag clusters (BIOBUZZ CELL undersides carry 4-tag clusters): in addition to one
 * AprilTagSingleDetection per decoded tag, the processor reports one AprilTagClusterDetection per
 * cluster with at least one tag found, with percentClusterFound = 25 per tag and the pose of the
 * cluster centre. This follows the repo's usage (mechanisms/AprilTagWebcam.java); the exact SDK
 * 12 semantics should be confirmed against the SDK when available.
 */
import { ArrayList, IllegalArgumentException, IllegalStateException, JEnum } from "../translator/runtime.ts";
import { host } from "./host.ts";
import { enumValueOf, WebcamNameImpl, type WebcamName } from "./hardware.ts";
import type { CameraDetection, CameraPort } from "./ports.ts";
import { AngleUnit, DistanceUnit, Size } from "./util.ts";
import { TAGS } from "../field/tags.ts";

class StreamFormat extends JEnum {
  static readonly YUY2 = new StreamFormat("YUY2", 0);
  static readonly MJPEG = new StreamFormat("MJPEG", 1);
  static values(): StreamFormat[] {
    return [this.YUY2, this.MJPEG];
  }
  static valueOf(n: string): StreamFormat {
    return enumValueOf(StreamFormat.values(), n);
  }
}

class CameraState extends JEnum {
  static readonly OPENING_CAMERA_DEVICE = new CameraState("OPENING_CAMERA_DEVICE", 0);
  static readonly CAMERA_DEVICE_READY = new CameraState("CAMERA_DEVICE_READY", 1);
  static readonly STARTING_STREAM = new CameraState("STARTING_STREAM", 2);
  static readonly STREAMING = new CameraState("STREAMING", 3);
  static readonly STOPPING_STREAM = new CameraState("STOPPING_STREAM", 4);
  static readonly CAMERA_DEVICE_CLOSED = new CameraState("CAMERA_DEVICE_CLOSED", 5);
  static readonly CLOSING_CAMERA_DEVICE = new CameraState("CLOSING_CAMERA_DEVICE", 6);
  static readonly ERROR = new CameraState("ERROR", 7);
  static values(): CameraState[] {
    return [this.OPENING_CAMERA_DEVICE, this.CAMERA_DEVICE_READY, this.STARTING_STREAM, this.STREAMING, this.STOPPING_STREAM, this.CAMERA_DEVICE_CLOSED, this.CLOSING_CAMERA_DEVICE, this.ERROR];
  }
  static valueOf(n: string): CameraState {
    return enumValueOf(CameraState.values(), n);
  }
}

export abstract class VisionProcessor {}

/** Seconds from VisionPortal.build() until frames stream (UVC open + stream start). */
export const CAMERA_OPEN_SECONDS = 1.2;

export class VisionPortal {
  static Builder: typeof VisionPortalBuilder;
  static StreamFormat = StreamFormat;
  static CameraState = CameraState;
  private closed = false;
  constructor(
    private readonly port: CameraPort,
    private readonly processors: VisionProcessor[],
    private readonly openedAt: number,
  ) {}
  static easyCreateWithDefaults(camera: WebcamName, ...procs: VisionProcessor[]): VisionPortal {
    const b = new VisionPortalBuilder().setCamera(camera);
    for (const p of procs) b.addProcessor(p);
    return b.build();
  }
  close(): void {
    this.closed = true;
    this.port.streaming = false;
    this.port.aprilTagEnabled = false;
  }
  stopStreaming(): void {
    this.port.streaming = false;
  }
  resumeStreaming(): void {
    if (!this.closed) this.port.streaming = true;
  }
  setProcessorEnabled(p: VisionProcessor, enabled: boolean): void {
    if (p instanceof AprilTagProcessor) this.port.aprilTagEnabled = enabled;
  }
  getProcessorEnabled(p: VisionProcessor): boolean {
    return p instanceof AprilTagProcessor ? this.port.aprilTagEnabled : false;
  }
  getCameraState(): CameraState {
    if (this.closed) return CameraState.CAMERA_DEVICE_CLOSED;
    if (host().time() < this.openedAt) return CameraState.OPENING_CAMERA_DEVICE;
    return this.port.streaming ? CameraState.STREAMING : CameraState.CAMERA_DEVICE_READY;
  }
  getFps(): number {
    return this.port.streaming ? 1 / this.port.framePeriod : 0;
  }
  stopLiveView(): void {}
  resumeLiveView(): void {}
}

class VisionPortalBuilder {
  private camera: CameraPort | null = null;
  private readonly processors: VisionProcessor[] = [];
  private size: Size | null = null;
  private autoStart = true;
  setCamera(c: WebcamName): VisionPortalBuilder {
    if (!(c instanceof WebcamNameImpl)) throw new IllegalArgumentException("setCamera: not a webcam");
    this.camera = c.port;
    return this;
  }
  setCameraResolution(s: Size): VisionPortalBuilder {
    this.size = s;
    return this;
  }
  setStreamFormat(_f: StreamFormat): VisionPortalBuilder {
    return this;
  }
  addProcessor(p: VisionProcessor): VisionPortalBuilder {
    this.processors.push(p);
    return this;
  }
  addProcessors(...ps: VisionProcessor[]): VisionPortalBuilder {
    this.processors.push(...ps);
    return this;
  }
  enableLiveView(_b: boolean): VisionPortalBuilder {
    return this;
  }
  setAutoStopLiveView(_b: boolean): VisionPortalBuilder {
    return this;
  }
  setShowStatsOverlay(_b: boolean): VisionPortalBuilder {
    return this;
  }
  setAutoStartStreamOnBuild(b: boolean): VisionPortalBuilder {
    this.autoStart = b;
    return this;
  }
  build(): VisionPortal {
    if (!this.camera) throw new IllegalStateException("VisionPortal.Builder: no camera set");
    const port = this.camera;
    if (this.size) {
      port.width = this.size.getWidth();
      port.height = this.size.getHeight();
    }
    const opened = host().time() + CAMERA_OPEN_SECONDS;
    for (const p of this.processors) if (p instanceof AprilTagProcessor) p.attach(port);
    port.aprilTagEnabled = this.processors.some((p) => p instanceof AprilTagProcessor);
    // streaming starts once the camera has opened; the simulator honours `openAt`
    port.streaming = this.autoStart;
    (port as any).openAt = opened;
    // build() itself blocks briefly while the camera thread starts
    host().charge(0.05);
    return new VisionPortal(port, this.processors, opened);
  }
}
VisionPortal.Builder = VisionPortalBuilder;

// ------------------------------------------------------------------------------- AprilTag

class TagFamily extends JEnum {
  static readonly TAG_36h11 = new TagFamily("TAG_36h11", 0);
  static readonly TAG_25h9 = new TagFamily("TAG_25h9", 1);
  static readonly TAG_16h5 = new TagFamily("TAG_16h5", 2);
  static readonly TAG_standard41h12 = new TagFamily("TAG_standard41h12", 3);
  static values(): TagFamily[] {
    return [this.TAG_36h11, this.TAG_25h9, this.TAG_16h5, this.TAG_standard41h12];
  }
}

export class Point {
  constructor(
    public x = 0,
    public y = 0,
  ) {}
}

export class AprilTagMetadata {
  constructor(
    public id: number,
    public name: string,
    public tagsize: number,
    public distanceUnit: DistanceUnit,
  ) {}
}

export class AprilTagLibrary {
  constructor(private readonly tags: AprilTagMetadata[]) {}
  lookupTag(id: number): AprilTagMetadata | null {
    return this.tags.find((t) => t.id === id) ?? null;
  }
  getAllTags(): AprilTagMetadata[] {
    return [...this.tags];
  }
}

export class AprilTagGameDatabase {
  static getBioBuzzTagLibrary(): AprilTagLibrary {
    return new AprilTagLibrary(TAGS.map((t) => new AprilTagMetadata(t.id, t.name, 3.25, DistanceUnit.INCH)));
  }
  static getCurrentGameTagLibrary(): AprilTagLibrary {
    return AprilTagGameDatabase.getBioBuzzTagLibrary();
  }
  static getSampleTagLibrary(): AprilTagLibrary {
    return new AprilTagLibrary([]);
  }
}

export class AprilTagPoseFtc {
  constructor(
    public x: number,
    public y: number,
    public z: number,
    public yaw: number,
    public pitch: number,
    public roll: number,
    public range: number,
    public bearing: number,
    public elevation: number,
  ) {}
}

export class AprilTagPoseRaw {
  constructor(
    public x: number,
    public y: number,
    public z: number,
  ) {}
}

export class AprilTagDetection {
  id = -1;
  hamming = 0;
  decisionMargin = 0;
  center: Point = new Point();
  corners: Point[] = [];
  metadata: AprilTagMetadata | null = null;
  ftcPose: AprilTagPoseFtc | null = null;
  rawPose: AprilTagPoseRaw | null = null;
  robotPose: unknown = null;
  frameAcquisitionNanoTime = 0;
}

export class AprilTagSingleDetection extends AprilTagDetection {}

export class AprilTagClusterDetection extends AprilTagDetection {
  percentClusterFound = 0;
  tagsFound: ArrayList<AprilTagSingleDetection> = new ArrayList();
}

export class AprilTagProcessor extends VisionProcessor {
  static Builder: typeof AprilTagProcessorBuilder;
  static TagFamily = TagFamily;
  private port: CameraPort | null = null;
  constructor(
    private readonly library: AprilTagLibrary,
    private readonly dist: DistanceUnit,
    private readonly ang: AngleUnit,
  ) {
    super();
  }
  static easyCreateWithDefaults(): AprilTagProcessor {
    return new AprilTagProcessorBuilder().build();
  }
  attach(port: CameraPort): void {
    this.port = port;
    if (this.decimation !== undefined) port.decimation = this.decimation;
  }
  getDetections(): ArrayList<AprilTagDetection> {
    host().charge(0.0001);
    if (!this.port || !this.port.aprilTagEnabled) return new ArrayList();
    return this.convert(this.port.detections);
  }
  getFreshDetections(): ArrayList<AprilTagDetection> | null {
    host().charge(0.0001);
    if (!this.port || !this.port.aprilTagEnabled) return null;
    if (this.port.consumedSeq === this.port.frameSeq) return null;
    this.port.consumedSeq = this.port.frameSeq;
    return this.convert(this.port.detections);
  }
  setDecimation(d: number): void {
    // takes effect on the next frame, as on the robot; only the faithful camera uses it
    this.decimation = d;
    if (this.port) this.port.decimation = d;
  }
  private decimation: number | undefined;
  setPoseSolver(_s: unknown): void {}
  getPerTagAvgPoseSolveTime(): number {
    return 2;
  }

  private convert(dets: CameraDetection[]): ArrayList<AprilTagDetection> {
    const out = new ArrayList<AprilTagDetection>();
    const singles = new Map<number, AprilTagSingleDetection>();
    for (const d of dets) {
      const s = new AprilTagSingleDetection();
      this.fill(s, d, d.id);
      singles.set(d.id, s);
      out.add(s);
    }
    // clusters: group by cell
    const byCluster = new Map<string, CameraDetection[]>();
    for (const d of dets) {
      const tag = TAGS.find((t) => t.id === d.id);
      if (!tag) continue;
      if (!byCluster.has(tag.cluster)) byCluster.set(tag.cluster, []);
      byCluster.get(tag.cluster)!.push(d);
    }
    for (const [cluster, ds] of byCluster) {
      const c = new AprilTagClusterDetection();
      // cluster pose: mean of member poses (the cluster centre lies between the two middle tags)
      const avg = (f: (d: CameraDetection) => number) => ds.reduce((s, d) => s + f(d), 0) / ds.length;
      const mean: CameraDetection = {
        id: -1,
        x: avg((d) => d.x),
        y: avg((d) => d.y),
        z: avg((d) => d.z),
        yaw: avg((d) => d.yaw),
        pitch: avg((d) => d.pitch),
        roll: avg((d) => d.roll),
        range: 0,
        bearing: 0,
        elevation: 0,
        cx: avg((d) => d.cx),
        cy: avg((d) => d.cy),
        corners: [],
        decisionMargin: avg((d) => d.decisionMargin),
        hamming: 0,
        captureTime: ds[0]!.captureTime,
      };
      mean.range = Math.hypot(mean.x, mean.y, mean.z);
      mean.bearing = (Math.atan2(-mean.x, mean.y) * 180) / Math.PI;
      mean.elevation = (Math.atan2(mean.z, mean.y) * 180) / Math.PI;
      this.fill(c, mean, -1);
      c.metadata = new AprilTagMetadata(-1, cluster, 3.25, DistanceUnit.INCH);
      c.percentClusterFound = Math.round((ds.length / 4) * 100);
      c.tagsFound = new ArrayList(ds.map((d) => singles.get(d.id)!));
      out.add(c);
    }
    return out;
  }

  private fill(t: AprilTagDetection, d: CameraDetection, id: number): void {
    const L = (v: number) => this.dist.fromInches(v);
    const A = (v: number) => this.ang.fromDegrees(v);
    t.id = id;
    t.hamming = d.hamming;
    t.decisionMargin = d.decisionMargin;
    t.center = new Point(d.cx, d.cy);
    t.corners = d.corners.map(([x, y]) => new Point(x, y));
    t.metadata = id >= 0 ? this.library.lookupTag(id) : null;
    t.frameAcquisitionNanoTime = Math.round(d.captureTime * 1e9);
    if (t.metadata || id < 0) {
      t.ftcPose = new AprilTagPoseFtc(L(d.x), L(d.y), L(d.z), A(d.yaw), A(d.pitch), A(d.roll), L(d.range), A(d.bearing), A(d.elevation));
      t.rawPose = new AprilTagPoseRaw(L(d.x), L(-d.z), L(d.y));
    }
  }
}

class AprilTagProcessorBuilder {
  private library = AprilTagGameDatabase.getCurrentGameTagLibrary();
  private dist = DistanceUnit.INCH;
  private ang = AngleUnit.DEGREES;
  setDrawTagID(_b: boolean): AprilTagProcessorBuilder {
    return this;
  }
  setDrawTagOutline(_b: boolean): AprilTagProcessorBuilder {
    return this;
  }
  setDrawAxes(_b: boolean): AprilTagProcessorBuilder {
    return this;
  }
  setDrawCubeProjection(_b: boolean): AprilTagProcessorBuilder {
    return this;
  }
  setOutputUnits(d: DistanceUnit, a: AngleUnit): AprilTagProcessorBuilder {
    this.dist = d;
    this.ang = a;
    return this;
  }
  setTagLibrary(l: AprilTagLibrary): AprilTagProcessorBuilder {
    this.library = l;
    return this;
  }
  setTagFamily(f: TagFamily): AprilTagProcessorBuilder {
    if (f !== TagFamily.TAG_36h11) throw new IllegalArgumentException("only TAG_36h11 is on the BIOBUZZ field");
    return this;
  }
  setLensIntrinsics(_fx: number, _fy: number, _cx: number, _cy: number): AprilTagProcessorBuilder {
    return this;
  }
  setCameraPose(_p: unknown, _o: unknown): AprilTagProcessorBuilder {
    return this;
  }
  setNumThreads(_n: number): AprilTagProcessorBuilder {
    return this;
  }
  build(): AprilTagProcessor {
    return new AprilTagProcessor(this.library, this.dist, this.ang);
  }
}
AprilTagProcessor.Builder = AprilTagProcessorBuilder;
