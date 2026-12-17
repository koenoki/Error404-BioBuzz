# AGENTS.md — `src/sdk/`: the simulated FTC SDK

What translated OpModes call instead of the real FTC SDK (`com.qualcomm.robotcore.*`,
`org.firstinspires.ftc.*`, goBILDA Pinpoint, VisionPortal/AprilTag, `java.lang` system classes).
Behaviour follows the real SDK classes (DcMotorImplEx, ServoImpl, LynxDcMotorController, …).

## Files

| File | Responsibility |
|---|---|
| `api.ts` | **The manifest**: every Java class/method/field translated code may use, with types (`name:Type` methods, `.name:Type` fields, `statics`, enum `constants`, `constructible`, `supers`, `typeParams`; `$class0` = "class of the first argument's class literal", for `hardwareMap.get`). The translator rejects anything not listed and uses the types for Java semantics. |
| `index.ts` | Re-exports everything translated code imports. |
| `host.ts` | The `Host` interface (implemented by `Simulation`, and by `tests/support/test-host.ts`): `time()`, `charge(s)`, `waitForStart`, `sleep`, `device(name)`, telemetry, files, random. `setHost()`/`host()` global; `$loop()`; `OpModeStopped` signal. |
| `ports.ts` | Device ports: plain state shared with the simulator (`MotorPort`, `ServoPort`, `CrServoPort`, `DigitalPort`, `DistancePort`, `VoltagePort`, `ImuPort`, `PinpointPort`, `CameraPort`) and `Hub` (transaction time, bulk-caching state). Values are in the hardware frame (before `Direction`). |
| `hardware.ts` | `HardwareMap`, `DcMotorImplEx`, servos, CR servos, digital, distance, IMU (BHI260), `LynxModule` (bulk caching), `GoBildaPinpointDriver`, `Gamepad`, enums. Every hub transaction charges `hub.transaction` seconds. |
| `opmode.ts` | `OpMode` / `LinearOpMode` on simulation time; `Autonomous`/`TeleOp`/`Disabled` annotation stubs. |
| `util.ts` | `ElapsedTime`, `Range`, `Telemetry`, units (`AngleUnit`, `DistanceUnit`, …), `Pose2D`/`Pose3D`, `JSystem` (`System.out`, `nanoTime`), `JThread.sleep`, `JRandom` (seeded from the host), virtual file IO (`JFile`, writers). |
| `vision.ts` | `VisionPortal`, `AprilTagProcessor`, detections (single + 4-tag CELL cluster detections) read from the `CameraPort`. |

## Adding SDK surface (an OpMode needs a missing method/class)

1. Implement it in the right file, matching the real SDK's behaviour and units (and charge bus time
   for hub I/O via `host().charge(...)`).
2. Add it to `API` in `api.ts` with exact Java types (statics vs instance, return type).
3. Export the class from `index.ts` (via its file) if new.
4. `bun test tests/sdk-manifest.test.ts tests/sdk-devices.test.ts` — the manifest test fails if a
   listed member does not exist on the implementation or a type is not exported.

## Adding a new device type

Port type in `ports.ts` → SDK class in `hardware.ts` (+ `HardwareMap.get` mapping, manifest entry)
→ config schema in `src/robot/config.ts` → create the port in `Simulation.build()` and update it in
`Simulation.updateSensors()`/`step()` (`src/sim/simulation.ts`) → a robot config that uses it → test.

## Rules

- Nothing here may use wall-clock time or `Math.random()`; time comes from `host().time()`, randomness
  from `host().random()`.
- Never silently no-op an unsupported feature; leave it out of the manifest so translation fails.
- Files written by robot code go to the host's `VirtualFiles` (in memory), never to disk.
