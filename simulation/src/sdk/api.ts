/**
 * API manifest: every Java class, method and field that translated code may use.
 *
 * The translator uses this to (1) reject anything else (requirement R-C4: unsupported API is a
 * translation error, never silently ignored) and (2) infer static types, which Java semantics
 * need (integer division, string conversion of doubles, overload choice).
 *
 * Format of member lists: space-separated `name:Type` entries. `name:Type` declares a method
 * returning Type; `.name:Type` declares a field. Static members go in `statics`. Type variables
 * of the class (`E` in `List<E>`) may appear as return types. The special return type `$class0`
 * means "the class named by the first argument's class literal" (HardwareMap.get).
 *
 * A test (tests/sdk-manifest.test.ts) checks that every entry exists on the implementation.
 */

export interface ApiClass {
  /** Fully qualified Java name. */
  fqn: string;
  kind: "class" | "interface" | "enum" | "annotation";
  /** Simple names of supertypes (classes or interfaces) in this manifest. */
  supers?: string[];
  typeParams?: string[];
  /** Instance members. */
  members?: string;
  /** Static members. */
  statics?: string;
  /** Enum constants. */
  constants?: string;
  /** Can be instantiated with `new` from Java. */
  constructible?: boolean;
  /** Can be extended by user code. */
  extensible?: boolean;
  /** Where the implementation is exported: "sdk" (default) or "rt" (Java runtime helpers). */
  module?: "sdk" | "rt";
  /** Export name in the module when it differs from the dotted Java simple name. */
  exportName?: string;
  /**
   * Functional interfaces: parameter types of the abstract method, comma-separated ("" for none);
   * type variables refer to the interface's typeParams (used to resolve method references).
   */
  sam?: string;
}

const RC = "com.qualcomm.robotcore";
const EXT = "org.firstinspires.ftc.robotcore.external";

export const API: Record<string, ApiClass> = {
  // ------------------------------------------------------------------ OpModes
  OpMode: {
    fqn: `${RC}.eventloop.opmode.OpMode`,
    kind: "class",
    extensible: true,
    members:
      ".hardwareMap:HardwareMap .telemetry:Telemetry .gamepad1:Gamepad .gamepad2:Gamepad .time:double " +
      "init:void init_loop:void start:void loop:void stop:void getRuntime:double resetRuntime:void " +
      "updateTelemetry:void requestOpModeStop:void terminateOpModeNow:void",
  },
  LinearOpMode: {
    fqn: `${RC}.eventloop.opmode.LinearOpMode`,
    kind: "class",
    supers: ["OpMode"],
    extensible: true,
    members:
      "runOpMode:void waitForStart:void opModeIsActive:boolean opModeInInit:boolean isStarted:boolean " +
      "isStopRequested:boolean idle:void sleep:void",
  },
  Autonomous: { fqn: `${RC}.eventloop.opmode.Autonomous`, kind: "annotation" },
  TeleOp: { fqn: `${RC}.eventloop.opmode.TeleOp`, kind: "annotation" },
  Disabled: { fqn: `${RC}.eventloop.opmode.Disabled`, kind: "annotation" },

  // ------------------------------------------------------------------ hardware
  HardwareMap: {
    fqn: `${RC}.hardware.HardwareMap`,
    kind: "class",
    members: "get:$class0 tryGet:$class0 getAll:List<$class0> .voltageSensor:DeviceMapping<VoltageSensor> .dcMotor:DeviceMapping<DcMotor> .servo:DeviceMapping<Servo>",
  },
  DeviceMapping: {
    fqn: `${RC}.hardware.HardwareMap.DeviceMapping`,
    kind: "class",
    typeParams: ["T"],
    members: "get:T iterator:Iterator<T> size:int",
  },
  HardwareDevice: {
    fqn: `${RC}.hardware.HardwareDevice`,
    kind: "interface",
    members: "getDeviceName:String getConnectionInfo:String getVersion:int resetDeviceConfigurationForOpMode:void close:void",
  },
  DcMotorSimple: {
    fqn: `${RC}.hardware.DcMotorSimple`,
    kind: "interface",
    supers: ["HardwareDevice"],
    members: "setDirection:void getDirection:DcMotorSimple.Direction setPower:void getPower:double",
  },
  "DcMotorSimple.Direction": { fqn: `${RC}.hardware.DcMotorSimple.Direction`, kind: "enum", constants: "FORWARD REVERSE", members: "inverted:DcMotorSimple.Direction" },
  DcMotor: {
    fqn: `${RC}.hardware.DcMotor`,
    kind: "interface",
    supers: ["DcMotorSimple"],
    members:
      "setMode:void getMode:DcMotor.RunMode setZeroPowerBehavior:void getZeroPowerBehavior:DcMotor.ZeroPowerBehavior " +
      "setTargetPosition:void getTargetPosition:int isBusy:boolean getCurrentPosition:int getPortNumber:int " +
      "setPowerFloat:void getPowerFloat:boolean getController:DcMotorController getMotorType:MotorConfigurationType",
  },
  "DcMotor.RunMode": {
    fqn: `${RC}.hardware.DcMotor.RunMode`,
    kind: "enum",
    constants: "RUN_WITHOUT_ENCODER RUN_USING_ENCODER RUN_TO_POSITION STOP_AND_RESET_ENCODER",
    members: "isPIDMode:boolean",
  },
  "DcMotor.ZeroPowerBehavior": { fqn: `${RC}.hardware.DcMotor.ZeroPowerBehavior`, kind: "enum", constants: "UNKNOWN BRAKE FLOAT" },
  DcMotorEx: {
    fqn: `${RC}.hardware.DcMotorEx`,
    kind: "interface",
    supers: ["DcMotor"],
    members:
      "setMotorEnable:void setMotorDisable:void isMotorEnabled:boolean setVelocity:void getVelocity:double " +
      "setPIDFCoefficients:void getPIDFCoefficients:PIDFCoefficients setPIDCoefficients:void " +
      "setVelocityPIDFCoefficients:void setPositionPIDFCoefficients:void setTargetPositionTolerance:void " +
      "getTargetPositionTolerance:int getCurrent:double getCurrentAlert:double setCurrentAlert:void isOverCurrent:boolean",
  },
  DcMotorController: { fqn: `${RC}.hardware.DcMotorController`, kind: "interface", members: "getMotorPower:double" },
  MotorConfigurationType: {
    fqn: `${RC}.hardware.configuration.typecontainers.MotorConfigurationType`,
    kind: "class",
    members: "getTicksPerRev:double getMaxRPM:double getAchieveableMaxTicksPerSecond:double getGearing:double",
  },
  CRServo: { fqn: `${RC}.hardware.CRServo`, kind: "interface", supers: ["DcMotorSimple"], members: "getPortNumber:int" },
  Servo: {
    fqn: `${RC}.hardware.Servo`,
    kind: "interface",
    supers: ["HardwareDevice"],
    members: "setPosition:void getPosition:double setDirection:void getDirection:Servo.Direction scaleRange:void getPortNumber:int",
    statics: ".MIN_POSITION:double .MAX_POSITION:double",
  },
  "Servo.Direction": { fqn: `${RC}.hardware.Servo.Direction`, kind: "enum", constants: "FORWARD REVERSE" },
  PIDFCoefficients: {
    fqn: `${RC}.hardware.PIDFCoefficients`,
    kind: "class",
    constructible: true,
    members: ".p:double .i:double .d:double .f:double toString:String",
  },
  PIDCoefficients: {
    fqn: `${RC}.hardware.PIDCoefficients`,
    kind: "class",
    constructible: true,
    members: ".p:double .i:double .d:double",
  },
  VoltageSensor: { fqn: `${RC}.hardware.VoltageSensor`, kind: "interface", supers: ["HardwareDevice"], members: "getVoltage:double" },
  DigitalChannel: {
    fqn: `${RC}.hardware.DigitalChannel`,
    kind: "interface",
    supers: ["HardwareDevice"],
    members: "getState:boolean setState:void setMode:void getMode:DigitalChannel.Mode",
  },
  DistanceSensor: {
    fqn: `${RC}.hardware.DistanceSensor`,
    kind: "interface",
    supers: ["HardwareDevice"],
    members: "getDistance:double",
  },
  "DigitalChannel.Mode": { fqn: `${RC}.hardware.DigitalChannel.Mode`, kind: "enum", constants: "INPUT OUTPUT" },
  IMU: {
    fqn: `${RC}.hardware.IMU`,
    kind: "interface",
    supers: ["HardwareDevice"],
    members: "initialize:boolean resetYaw:void getRobotYawPitchRollAngles:YawPitchRollAngles getRobotAngularVelocity:AngularVelocity",
  },
  "IMU.Parameters": { fqn: `${RC}.hardware.IMU.Parameters`, kind: "class", constructible: true },
  ImuOrientationOnRobot: { fqn: `${RC}.hardware.ImuOrientationOnRobot`, kind: "interface" },
  Gamepad: {
    fqn: `${RC}.hardware.Gamepad`,
    kind: "class",
    members:
      ".left_stick_x:float .left_stick_y:float .right_stick_x:float .right_stick_y:float .left_trigger:float .right_trigger:float " +
      ".a:boolean .b:boolean .x:boolean .y:boolean .left_bumper:boolean .right_bumper:boolean .dpad_up:boolean .dpad_down:boolean " +
      ".dpad_left:boolean .dpad_right:boolean .start:boolean .back:boolean .guide:boolean .left_stick_button:boolean .right_stick_button:boolean " +
      "rumble:void rumbleBlips:void stopRumble:void isRumbling:boolean setLedColor:void",
  },
  LynxModule: {
    fqn: "com.qualcomm.hardware.lynx.LynxModule",
    kind: "class",
    supers: ["HardwareDevice"],
    members: "setBulkCachingMode:void clearBulkCache:void getInputVoltage:double",
  },
  "LynxModule.BulkCachingMode": { fqn: "com.qualcomm.hardware.lynx.LynxModule.BulkCachingMode", kind: "enum", constants: "OFF AUTO MANUAL" },
  RevHubOrientationOnRobot: {
    fqn: "com.qualcomm.hardware.rev.RevHubOrientationOnRobot",
    kind: "class",
    supers: ["ImuOrientationOnRobot"],
    constructible: true,
  },
  "RevHubOrientationOnRobot.LogoFacingDirection": {
    fqn: "com.qualcomm.hardware.rev.RevHubOrientationOnRobot.LogoFacingDirection",
    kind: "enum",
    constants: "UP DOWN FORWARD BACKWARD LEFT RIGHT",
  },
  "RevHubOrientationOnRobot.UsbFacingDirection": {
    fqn: "com.qualcomm.hardware.rev.RevHubOrientationOnRobot.UsbFacingDirection",
    kind: "enum",
    constants: "UP DOWN FORWARD BACKWARD LEFT RIGHT",
  },
  GoBildaPinpointDriver: {
    fqn: "com.qualcomm.hardware.gobilda.GoBildaPinpointDriver",
    kind: "class",
    supers: ["HardwareDevice"],
    members:
      "update:void setOffsets:void setEncoderResolution:void setEncoderDirections:void resetPosAndIMU:void recalibrateIMU:void " +
      "setPosition:void setPosX:void setPosY:void setHeading:void getPosition:Pose2D getPosX:double getPosY:double getHeading:double " +
      "getVelX:double getVelY:double getHeadingVelocity:double getEncoderX:int getEncoderY:int getDeviceStatus:GoBildaPinpointDriver.DeviceStatus " +
      "getLoopTime:int getFrequency:double setYawScalar:void",
  },
  "GoBildaPinpointDriver.GoBildaOdometryPods": {
    fqn: "com.qualcomm.hardware.gobilda.GoBildaPinpointDriver.GoBildaOdometryPods",
    kind: "enum",
    constants: "goBILDA_SWINGARM_POD goBILDA_4_BAR_POD",
  },
  "GoBildaPinpointDriver.EncoderDirection": {
    fqn: "com.qualcomm.hardware.gobilda.GoBildaPinpointDriver.EncoderDirection",
    kind: "enum",
    constants: "FORWARD REVERSED",
  },
  "GoBildaPinpointDriver.DeviceStatus": {
    fqn: "com.qualcomm.hardware.gobilda.GoBildaPinpointDriver.DeviceStatus",
    kind: "enum",
    constants: "NOT_READY READY CALIBRATING FAULT_X_POD_NOT_DETECTED FAULT_Y_POD_NOT_DETECTED FAULT_NO_PODS_DETECTED FAULT_IMU_RUNAWAY FAULT_BAD_READ",
  },
  "GoBildaPinpointDriver.ReadData": {
    fqn: "com.qualcomm.hardware.gobilda.GoBildaPinpointDriver.ReadData",
    kind: "enum",
    constants: "ONLY_UPDATE_HEADING",
  },

  // ------------------------------------------------------------------ util
  ElapsedTime: {
    fqn: `${RC}.util.ElapsedTime`,
    kind: "class",
    constructible: true,
    members:
      "reset:void time:double seconds:double milliseconds:double nanoseconds:long startTime:double startTimeNanoseconds:long " +
      "now:double getResolution:ElapsedTime.Resolution toString:String",
  },
  "ElapsedTime.Resolution": { fqn: `${RC}.util.ElapsedTime.Resolution`, kind: "enum", constants: "SECONDS MILLISECONDS" },
  Range: { fqn: `${RC}.util.Range`, kind: "class", statics: "clip:$numeric0 scale:double throwIfRangeIsInvalid:void" },
  RobotLog: { fqn: `${RC}.util.RobotLog`, kind: "class", statics: "d:void i:void w:void e:void v:void" },

  // ------------------------------------------------------------------ telemetry and navigation
  Telemetry: {
    fqn: `${EXT}.Telemetry`,
    kind: "interface",
    members:
      "addData:Telemetry.Item addLine:Telemetry.Line update:boolean clear:void clearAll:void setAutoClear:void isAutoClear:boolean " +
      "speak:void setMsTransmissionInterval:void getMsTransmissionInterval:int log:Telemetry.Log setDisplayFormat:void",
  },
  "Telemetry.Item": { fqn: `${EXT}.Telemetry.Item`, kind: "interface", members: "setValue:Telemetry.Item addData:Telemetry.Item setRetained:Telemetry.Item" },
  "Telemetry.Line": { fqn: `${EXT}.Telemetry.Line`, kind: "interface", members: "addData:Telemetry.Item" },
  "Telemetry.Log": { fqn: `${EXT}.Telemetry.Log`, kind: "interface", members: "add:void clear:void setCapacity:void" },
  "Telemetry.DisplayFormat": { fqn: `${EXT}.Telemetry.DisplayFormat`, kind: "enum", constants: "CLASSIC MONOSPACE HTML" },
  AngleUnit: {
    fqn: `${EXT}.navigation.AngleUnit`,
    kind: "enum",
    constants: "DEGREES RADIANS",
    members: "fromRadians:double fromDegrees:double toRadians:double toDegrees:double normalize:double fromUnit:double",
    statics: "normalizeRadians:double normalizeDegrees:double",
  },
  UnnormalizedAngleUnit: {
    fqn: `${EXT}.navigation.UnnormalizedAngleUnit`,
    kind: "enum",
    constants: "DEGREES RADIANS",
    members: "fromRadians:double fromDegrees:double toRadians:double toDegrees:double getNormalized:AngleUnit",
  },
  CurrentUnit: {
    fqn: `${EXT}.navigation.CurrentUnit`,
    kind: "enum",
    constants: "AMPS MILLIAMPS",
    members: "toAmps:double toMilliAmps:double",
  },
  DistanceUnit: {
    fqn: `${EXT}.navigation.DistanceUnit`,
    kind: "enum",
    constants: "METER CM MM INCH",
    members: "fromMeters:double fromInches:double fromCm:double fromMm:double toMeters:double toInches:double toCm:double toMm:double fromUnit:double",
  },
  YawPitchRollAngles: {
    fqn: `${EXT}.navigation.YawPitchRollAngles`,
    kind: "class",
    members: "getYaw:double getPitch:double getRoll:double getAcquisitionTime:long",
  },
  AngularVelocity: {
    fqn: `${EXT}.navigation.AngularVelocity`,
    kind: "class",
    members: ".xRotationRate:float .yRotationRate:float .zRotationRate:float .unit:AngleUnit",
  },
  Pose2D: {
    fqn: `${EXT}.navigation.Pose2D`,
    kind: "class",
    constructible: true,
    members: "getX:double getY:double getHeading:double",
  },
  Position: {
    fqn: `${EXT}.navigation.Position`,
    kind: "class",
    constructible: true,
    members: ".x:double .y:double .z:double .unit:DistanceUnit",
  },
  WebcamName: { fqn: `${EXT}.hardware.camera.WebcamName`, kind: "interface", supers: ["HardwareDevice"] },
  Size: { fqn: "android.util.Size", kind: "class", constructible: true, members: "getWidth:int getHeight:int" },

  // ------------------------------------------------------------------ vision
  VisionPortal: {
    fqn: "org.firstinspires.ftc.vision.VisionPortal",
    kind: "class",
    members:
      "close:void stopStreaming:void resumeStreaming:void setProcessorEnabled:void getProcessorEnabled:boolean " +
      "getCameraState:VisionPortal.CameraState getFps:float stopLiveView:void resumeLiveView:void",
    statics: "easyCreateWithDefaults:VisionPortal",
  },
  "VisionPortal.Builder": {
    fqn: "org.firstinspires.ftc.vision.VisionPortal.Builder",
    kind: "class",
    constructible: true,
    members:
      "setCamera:VisionPortal.Builder setCameraResolution:VisionPortal.Builder setStreamFormat:VisionPortal.Builder " +
      "addProcessor:VisionPortal.Builder addProcessors:VisionPortal.Builder enableLiveView:VisionPortal.Builder " +
      "setAutoStopLiveView:VisionPortal.Builder setShowStatsOverlay:VisionPortal.Builder setAutoStartStreamOnBuild:VisionPortal.Builder build:VisionPortal",
  },
  "VisionPortal.StreamFormat": { fqn: "org.firstinspires.ftc.vision.VisionPortal.StreamFormat", kind: "enum", constants: "YUY2 MJPEG" },
  "VisionPortal.CameraState": {
    fqn: "org.firstinspires.ftc.vision.VisionPortal.CameraState",
    kind: "enum",
    constants: "OPENING_CAMERA_DEVICE CAMERA_DEVICE_READY STARTING_STREAM STREAMING STOPPING_STREAM CAMERA_DEVICE_CLOSED CLOSING_CAMERA_DEVICE ERROR",
  },
  VisionProcessor: { fqn: "org.firstinspires.ftc.vision.VisionProcessor", kind: "interface" },
  AprilTagProcessor: {
    fqn: "org.firstinspires.ftc.vision.apriltag.AprilTagProcessor",
    kind: "class",
    supers: ["VisionProcessor"],
    members: "getDetections:List<AprilTagDetection> getFreshDetections:List<AprilTagDetection> setDecimation:void setPoseSolver:void getPerTagAvgPoseSolveTime:int",
    statics: "easyCreateWithDefaults:AprilTagProcessor",
  },
  "AprilTagProcessor.Builder": {
    fqn: "org.firstinspires.ftc.vision.apriltag.AprilTagProcessor.Builder",
    kind: "class",
    constructible: true,
    members:
      "setDrawTagID:AprilTagProcessor.Builder setDrawTagOutline:AprilTagProcessor.Builder setDrawAxes:AprilTagProcessor.Builder " +
      "setDrawCubeProjection:AprilTagProcessor.Builder setOutputUnits:AprilTagProcessor.Builder setTagLibrary:AprilTagProcessor.Builder " +
      "setTagFamily:AprilTagProcessor.Builder setLensIntrinsics:AprilTagProcessor.Builder setCameraPose:AprilTagProcessor.Builder " +
      "setNumThreads:AprilTagProcessor.Builder build:AprilTagProcessor",
  },
  "AprilTagProcessor.TagFamily": { fqn: "org.firstinspires.ftc.vision.apriltag.AprilTagProcessor.TagFamily", kind: "enum", constants: "TAG_36h11 TAG_25h9 TAG_16h5 TAG_standard41h12" },
  AprilTagDetection: {
    fqn: "org.firstinspires.ftc.vision.apriltag.AprilTagDetection",
    kind: "class",
    members:
      // SDK 12: `id` is on AprilTagSingleDetection only (a cluster has none)
      ".hamming:int .decisionMargin:float .center:Point .corners:Point[] .metadata:AprilTagMetadata " +
      ".ftcPose:AprilTagPoseFtc .rawPose:AprilTagPoseRaw .robotPose:Pose3D .frameAcquisitionNanoTime:long",
  },
  AprilTagSingleDetection: {
    fqn: "org.firstinspires.ftc.vision.apriltag.AprilTagSingleDetection",
    kind: "class",
    supers: ["AprilTagDetection"],
    members: ".id:int",
  },
  AprilTagClusterDetection: {
    fqn: "org.firstinspires.ftc.vision.apriltag.AprilTagClusterDetection",
    kind: "class",
    supers: ["AprilTagDetection"],
    members: ".percentClusterFound:int .tagsFound:List<AprilTagSingleDetection>",
  },
  AprilTagMetadata: {
    fqn: "org.firstinspires.ftc.vision.apriltag.AprilTagMetadata",
    kind: "class",
    members: ".id:int .name:String .tagsize:double .distanceUnit:DistanceUnit",
  },
  AprilTagPoseFtc: {
    fqn: "org.firstinspires.ftc.vision.apriltag.AprilTagPoseFtc",
    kind: "class",
    members: ".x:double .y:double .z:double .yaw:double .pitch:double .roll:double .range:double .bearing:double .elevation:double",
  },
  AprilTagPoseRaw: { fqn: "org.firstinspires.ftc.vision.apriltag.AprilTagPoseRaw", kind: "class", members: ".x:double .y:double .z:double" },
  AprilTagGameDatabase: {
    fqn: "org.firstinspires.ftc.vision.apriltag.AprilTagGameDatabase",
    kind: "class",
    statics: "getCurrentGameTagLibrary:AprilTagLibrary getBioBuzzTagLibrary:AprilTagLibrary getSampleTagLibrary:AprilTagLibrary",
  },
  AprilTagLibrary: { fqn: "org.firstinspires.ftc.vision.apriltag.AprilTagLibrary", kind: "class", members: "lookupTag:AprilTagMetadata getAllTags:AprilTagMetadata[]" },
  Point: { fqn: "org.opencv.core.Point", kind: "class", members: ".x:double .y:double" },
  Pose3D: {
    fqn: `${EXT}.navigation.Pose3D`,
    kind: "class",
    members: "getPosition:Position getOrientation:YawPitchRollAngles",
  },

  // ------------------------------------------------------------------ java.lang / java.util
  Math: {
    fqn: "java.lang.Math",
    kind: "class",
    module: "rt",
    exportName: "JMath",
    statics:
      "abs:$numeric0 max:$numeric01 min:$numeric01 sqrt:double cbrt:double pow:double exp:double log:double log10:double " +
      "sin:double cos:double tan:double asin:double acos:double atan:double atan2:double sinh:double cosh:double tanh:double hypot:double " +
      "toRadians:double toDegrees:double round:$round0 floor:double ceil:double rint:double signum:double random:double " +
      "floorDiv:$numeric01 floorMod:$numeric01 copySign:double ulp:double clamp:$numeric0 .PI:double .E:double",
  },
  String: {
    fqn: "java.lang.String",
    kind: "class",
    module: "rt",
    exportName: "JString",
    members:
      "equals:boolean equalsIgnoreCase:boolean length:int isEmpty:boolean charAt:char substring:String indexOf:int lastIndexOf:int " +
      "contains:boolean startsWith:boolean endsWith:boolean toUpperCase:String toLowerCase:String trim:String replace:String " +
      "split:String[] compareTo:int hashCode:int toString:String concat:String",
    statics: "format:String valueOf:String join:String",
  },
  Integer: {
    fqn: "java.lang.Integer",
    kind: "class",
    module: "rt",
    exportName: "JInteger",
    members: "intValue:int doubleValue:double longValue:long equals:boolean toString:String compareTo:int",
    statics: "parseInt:int valueOf:Integer toString:String max:int min:int abs:int signum:int compare:int sum:int toHexString:String toBinaryString:String .MAX_VALUE:int .MIN_VALUE:int",
  },
  Long: {
    fqn: "java.lang.Long",
    kind: "class",
    module: "rt",
    exportName: "JLong",
    members: "intValue:int doubleValue:double longValue:long equals:boolean toString:String",
    statics: "parseLong:long valueOf:Long toString:String max:long min:long compare:int .MAX_VALUE:long .MIN_VALUE:long",
  },
  Double: {
    fqn: "java.lang.Double",
    kind: "class",
    module: "rt",
    exportName: "JDouble",
    members: "intValue:int doubleValue:double longValue:long equals:boolean toString:String isNaN:boolean compareTo:int",
    statics:
      "parseDouble:double valueOf:Double toString:String isNaN:boolean isInfinite:boolean isFinite:boolean max:double min:double compare:int sum:double " +
      ".MAX_VALUE:double .MIN_VALUE:double .POSITIVE_INFINITY:double .NEGATIVE_INFINITY:double .NaN:double",
  },
  Float: {
    fqn: "java.lang.Float",
    kind: "class",
    module: "rt",
    exportName: "JFloat",
    members: "floatValue:float doubleValue:double intValue:int",
    statics: "parseFloat:float valueOf:Float toString:String isNaN:boolean .MAX_VALUE:float .MIN_VALUE:float",
  },
  Boolean: {
    fqn: "java.lang.Boolean",
    kind: "class",
    module: "rt",
    exportName: "JBoolean",
    members: "booleanValue:boolean equals:boolean toString:String",
    statics: "parseBoolean:boolean valueOf:Boolean toString:String .TRUE:Boolean .FALSE:Boolean",
  },
  Character: {
    fqn: "java.lang.Character",
    kind: "class",
    module: "rt",
    exportName: "JCharacter",
    statics: "isDigit:boolean isLetter:boolean isWhitespace:boolean toUpperCase:char toLowerCase:char",
  },
  Object: { fqn: "java.lang.Object", kind: "class", module: "rt", exportName: "JObject", members: "equals:boolean hashCode:int toString:String getClass:Class", extensible: true, constructible: true },
  Class: { fqn: "java.lang.Class", kind: "class", module: "rt", exportName: "JClass", members: "getSimpleName:String getName:String" },
  Number: { fqn: "java.lang.Number", kind: "class", module: "rt", exportName: "JNumber", members: "intValue:int doubleValue:double longValue:long floatValue:float" },
  CharSequence: { fqn: "java.lang.CharSequence", kind: "interface", module: "rt", exportName: "JCharSequence" },
  Comparable: { fqn: "java.lang.Comparable", kind: "interface", module: "rt", exportName: "JComparable", typeParams: ["T"], members: "compareTo:int", sam: "T" },
  Runnable: { fqn: "java.lang.Runnable", kind: "interface", module: "rt", exportName: "JRunnable", members: "run:void", sam: "" },
  Iterable: { fqn: "java.lang.Iterable", kind: "interface", module: "rt", exportName: "JIterable", typeParams: ["T"], members: "iterator:Iterator<T> forEach:void" },
  System: {
    fqn: "java.lang.System",
    kind: "class",
    exportName: "JSystem",
    statics: "currentTimeMillis:long nanoTime:long arraycopy:void .out:PrintStream .err:PrintStream",
  },
  File: {
    fqn: "java.io.File",
    kind: "class",
    exportName: "JFile",
    constructible: true,
    members: "mkdirs:boolean mkdir:boolean exists:boolean getPath:String getAbsolutePath:String getName:String getParent:String toString:String",
  },
  Writer: { fqn: "java.io.Writer", kind: "class", exportName: "JWriter", members: "write:void append:Writer flush:void close:void" },
  FileWriter: { fqn: "java.io.FileWriter", kind: "class", exportName: "JFileWriter", supers: ["Writer"], constructible: true },
  BufferedWriter: { fqn: "java.io.BufferedWriter", kind: "class", exportName: "JBufferedWriter", supers: ["Writer"], constructible: true, members: "newLine:void" },
  PrintWriter: {
    fqn: "java.io.PrintWriter",
    kind: "class",
    exportName: "JPrintWriter",
    supers: ["Writer"],
    constructible: true,
    members: "print:void println:void printf:PrintWriter format:PrintWriter checkError:boolean",
  },
  IOException: { fqn: "java.io.IOException", kind: "class", supers: ["Exception"], constructible: true },
  PrintStream: { fqn: "java.io.PrintStream", kind: "class", exportName: "JPrintStream", members: "println:void print:void printf:PrintStream format:PrintStream flush:void" },
  Thread: { fqn: "java.lang.Thread", kind: "class", exportName: "JThread", statics: "sleep:void yield:void currentThread:Thread", members: "isInterrupted:boolean interrupt:void" },
  StringBuilder: {
    fqn: "java.lang.StringBuilder",
    kind: "class",
    module: "rt",
    constructible: true,
    members: "append:StringBuilder length:int setLength:void toString:String",
  },
  Throwable: { fqn: "java.lang.Throwable", kind: "class", module: "rt", constructible: true, extensible: true, members: "getMessage:String getLocalizedMessage:String getCause:Throwable printStackTrace:void toString:String" },
  Exception: { fqn: "java.lang.Exception", kind: "class", module: "rt", supers: ["Throwable"], constructible: true, extensible: true },
  RuntimeException: { fqn: "java.lang.RuntimeException", kind: "class", module: "rt", supers: ["Exception"], constructible: true, extensible: true },
  InterruptedException: { fqn: "java.lang.InterruptedException", kind: "class", module: "rt", supers: ["Exception"], constructible: true },
  IllegalArgumentException: { fqn: "java.lang.IllegalArgumentException", kind: "class", module: "rt", supers: ["RuntimeException"], constructible: true, extensible: true },
  IllegalStateException: { fqn: "java.lang.IllegalStateException", kind: "class", module: "rt", supers: ["RuntimeException"], constructible: true, extensible: true },
  ArithmeticException: { fqn: "java.lang.ArithmeticException", kind: "class", module: "rt", supers: ["RuntimeException"], constructible: true },
  NullPointerException: { fqn: "java.lang.NullPointerException", kind: "class", module: "rt", supers: ["RuntimeException"], constructible: true },
  ClassCastException: { fqn: "java.lang.ClassCastException", kind: "class", module: "rt", supers: ["RuntimeException"], constructible: true },
  IndexOutOfBoundsException: { fqn: "java.lang.IndexOutOfBoundsException", kind: "class", module: "rt", supers: ["RuntimeException"], constructible: true },
  ArrayIndexOutOfBoundsException: { fqn: "java.lang.ArrayIndexOutOfBoundsException", kind: "class", module: "rt", supers: ["IndexOutOfBoundsException"], constructible: true },
  UnsupportedOperationException: { fqn: "java.lang.UnsupportedOperationException", kind: "class", module: "rt", supers: ["RuntimeException"], constructible: true },
  NumberFormatException: { fqn: "java.lang.NumberFormatException", kind: "class", module: "rt", supers: ["IllegalArgumentException"], constructible: true },
  Override: { fqn: "java.lang.Override", kind: "annotation", module: "rt" },
  SuppressWarnings: { fqn: "java.lang.SuppressWarnings", kind: "annotation", module: "rt" },
  Deprecated: { fqn: "java.lang.Deprecated", kind: "annotation", module: "rt" },
  FunctionalInterface: { fqn: "java.lang.FunctionalInterface", kind: "annotation", module: "rt" },
  SafeVarargs: { fqn: "java.lang.SafeVarargs", kind: "annotation", module: "rt" },
  SuppressLint: { fqn: "android.annotation.SuppressLint", kind: "annotation", module: "rt" },

  List: {
    fqn: "java.util.List",
    kind: "interface",
    module: "rt",
    exportName: "ArrayList",
    typeParams: ["E"],
    supers: ["Iterable"],
    members:
      "add:boolean addAll:boolean get:E set:E remove:$listRemove size:int isEmpty:boolean clear:void contains:boolean indexOf:int iterator:Iterator<E> forEach:void toArray:$toArray toString:String equals:boolean hashCode:int",
    statics: "of:List",
  },
  ArrayList: { fqn: "java.util.ArrayList", kind: "class", module: "rt", typeParams: ["E"], supers: ["List"], constructible: true },
  LinkedList: { fqn: "java.util.LinkedList", kind: "class", module: "rt", typeParams: ["E"], supers: ["List"], constructible: true, exportName: "ArrayList" },
  Collection: { fqn: "java.util.Collection", kind: "interface", module: "rt", typeParams: ["E"], supers: ["Iterable"], exportName: "ArrayList", members: "size:int isEmpty:boolean contains:boolean" },
  Iterator: { fqn: "java.util.Iterator", kind: "interface", module: "rt", exportName: "Iterator_", typeParams: ["E"], members: "hasNext:boolean next:E" },
  Arrays: { fqn: "java.util.Arrays", kind: "class", module: "rt", statics: "asList:List fill:void toString:String sort:void copyOf:$arg0 copyOfRange:$arg0 equals:boolean hashCode:int" },
  Collections: { fqn: "java.util.Collections", kind: "class", module: "rt", statics: "emptyList:List unmodifiableList:List singletonList:List" },
  Map: {
    fqn: "java.util.Map",
    kind: "interface",
    module: "rt",
    exportName: "HashMap",
    typeParams: ["K", "V"],
    members:
      "put:V get:V getOrDefault:V containsKey:boolean remove:V size:int isEmpty:boolean clear:void keySet:List<K> values:List<V> " +
      "entrySet:List<Map.Entry<K,V>> putIfAbsent:V computeIfAbsent:V forEach:void",
  },
  "Map.Entry": { fqn: "java.util.Map.Entry", kind: "interface", module: "rt", exportName: "MapEntry", typeParams: ["K", "V"], members: "getKey:K getValue:V equals:boolean hashCode:int" },
  NavigableMap: {
    fqn: "java.util.NavigableMap",
    kind: "interface",
    module: "rt",
    exportName: "TreeMap",
    typeParams: ["K", "V"],
    supers: ["Map"],
    members:
      "firstKey:K lastKey:K firstEntry:Map.Entry<K,V> lastEntry:Map.Entry<K,V> floorEntry:Map.Entry<K,V> floorKey:K ceilingEntry:Map.Entry<K,V> ceilingKey:K " +
      "lowerEntry:Map.Entry<K,V> lowerKey:K higherEntry:Map.Entry<K,V> higherKey:K",
  },
  SortedMap: { fqn: "java.util.SortedMap", kind: "interface", module: "rt", exportName: "TreeMap", typeParams: ["K", "V"], supers: ["Map"], members: "firstKey:K lastKey:K" },
  TreeMap: { fqn: "java.util.TreeMap", kind: "class", module: "rt", typeParams: ["K", "V"], supers: ["NavigableMap", "SortedMap"], constructible: true, extensible: true },
  Queue: { fqn: "java.util.Queue", kind: "interface", module: "rt", exportName: "ArrayDeque", typeParams: ["E"], supers: ["Collection"], members: "add:boolean offer:boolean remove:E poll:E peek:E element:E" },
  Deque: {
    fqn: "java.util.Deque",
    kind: "interface",
    module: "rt",
    exportName: "ArrayDeque",
    typeParams: ["E"],
    supers: ["Queue"],
    members:
      "addFirst:void addLast:void offerFirst:boolean offerLast:boolean push:void pop:E removeFirst:E removeLast:E pollFirst:E pollLast:E " +
      "peekFirst:E peekLast:E getFirst:E getLast:E addAll:boolean clear:void iterator:Iterator<E> forEach:void toString:String",
  },
  ArrayDeque: { fqn: "java.util.ArrayDeque", kind: "class", module: "rt", typeParams: ["E"], supers: ["Deque"], constructible: true },
  Objects: {
    fqn: "java.util.Objects",
    kind: "class",
    module: "rt",
    statics: "equals:boolean hashCode:int hash:int isNull:boolean nonNull:boolean toString:String requireNonNull:$arg0 requireNonNullElse:$arg0",
  },
  OptionalDouble: { fqn: "java.util.OptionalDouble", kind: "class", module: "rt", statics: "empty:OptionalDouble of:OptionalDouble", members: "isPresent:boolean isEmpty:boolean getAsDouble:double orElse:double toString:String" },
  TimeUnit: {
    fqn: "java.util.concurrent.TimeUnit",
    kind: "enum",
    module: "rt",
    constants: "NANOSECONDS MICROSECONDS MILLISECONDS SECONDS MINUTES HOURS DAYS",
    members: "convert:long toNanos:long toMicros:long toMillis:long toSeconds:long toMinutes:long",
  },
  HashMap: { fqn: "java.util.HashMap", kind: "class", module: "rt", typeParams: ["K", "V"], supers: ["Map"], constructible: true },
  LinkedHashMap: { fqn: "java.util.LinkedHashMap", kind: "class", module: "rt", typeParams: ["K", "V"], supers: ["Map"], constructible: true, exportName: "HashMap" },
  Locale: { fqn: "java.util.Locale", kind: "class", module: "rt", exportName: "JLocale", statics: ".US:Locale .ENGLISH:Locale .ROOT:Locale getDefault:Locale" },
  Random: { fqn: "java.util.Random", kind: "class", exportName: "JRandom", constructible: true, members: "nextDouble:double nextFloat:float nextInt:int nextLong:long nextBoolean:boolean nextGaussian:double setSeed:void" },
  Supplier: { fqn: "java.util.function.Supplier", kind: "interface", module: "rt", exportName: "JFunctional", typeParams: ["T"], members: "get:T", sam: "" },
  Function: { fqn: "java.util.function.Function", kind: "interface", module: "rt", exportName: "JFunctional", typeParams: ["T", "R"], members: "apply:R", sam: "T" },
  BiFunction: { fqn: "java.util.function.BiFunction", kind: "interface", module: "rt", exportName: "JFunctional", typeParams: ["T", "U", "R"], members: "apply:R", sam: "T,U" },
  UnaryOperator: { fqn: "java.util.function.UnaryOperator", kind: "interface", module: "rt", exportName: "JFunctional", typeParams: ["T"], members: "apply:T", sam: "T" },
  Consumer: { fqn: "java.util.function.Consumer", kind: "interface", module: "rt", exportName: "JFunctional", typeParams: ["T"], members: "accept:void", sam: "T" },
  BiConsumer: { fqn: "java.util.function.BiConsumer", kind: "interface", module: "rt", exportName: "JFunctional", typeParams: ["T", "U"], members: "accept:void", sam: "T,U" },
  Predicate: { fqn: "java.util.function.Predicate", kind: "interface", module: "rt", exportName: "JFunctional", typeParams: ["T"], members: "test:boolean", sam: "T" },
  BooleanSupplier: { fqn: "java.util.function.BooleanSupplier", kind: "interface", module: "rt", exportName: "JFunctional", members: "getAsBoolean:boolean", sam: "" },
  DoubleSupplier: { fqn: "java.util.function.DoubleSupplier", kind: "interface", module: "rt", exportName: "JFunctional", members: "getAsDouble:double", sam: "" },
  DoubleUnaryOperator: { fqn: "java.util.function.DoubleUnaryOperator", kind: "interface", module: "rt", exportName: "JFunctional", members: "applyAsDouble:double", sam: "double" },
  DoubleBinaryOperator: { fqn: "java.util.function.DoubleBinaryOperator", kind: "interface", module: "rt", exportName: "JFunctional", members: "applyAsDouble:double", sam: "double,double" },
  ToDoubleFunction: { fqn: "java.util.function.ToDoubleFunction", kind: "interface", module: "rt", exportName: "JFunctional", typeParams: ["T"], members: "applyAsDouble:double", sam: "T" },
  Comparator: { fqn: "java.util.Comparator", kind: "interface", module: "rt", exportName: "JFunctional", typeParams: ["T"], members: "compare:int", sam: "T,T" },
};

/** Lookup by fully qualified name. Nested types are registered with a dotted FQN. */
export const API_BY_FQN: Map<string, [string, ApiClass]> = new Map(Object.entries(API).map(([k, v]) => [v.fqn, [k, v]]));

export interface ParsedMember {
  name: string;
  type: string;
  isField: boolean;
}

export function parseMembers(s: string | undefined): ParsedMember[] {
  if (!s) return [];
  return s
    .split(/\s+/)
    .filter(Boolean)
    .map((e) => {
      const isField = e.startsWith(".");
      const body = isField ? e.slice(1) : e;
      const i = body.indexOf(":");
      return { name: body.slice(0, i), type: body.slice(i + 1), isField };
    });
}

/** Packages whose wildcard imports are allowed: every manifest class under them is imported. */
export function classesInPackage(pkg: string): string[] {
  const out: string[] = [];
  for (const [k, v] of Object.entries(API)) {
    const lastDot = v.fqn.lastIndexOf(".");
    const owner = v.fqn.slice(0, lastDot);
    if (owner === pkg && !k.includes(".")) out.push(k);
  }
  return out;
}
