/**
 * The API manifest (src/sdk/api.ts) is what the translator accepts. Everything it lists must
 * exist in the simulated SDK, or translated code would fail at runtime instead of at translation.
 */
import { expect, test } from "bun:test";
import * as sdk from "../src/sdk/index.ts";
import * as rt from "../src/translator/runtime.ts";
import { API, parseMembers } from "../src/sdk/api.ts";

function resolve(key: string): any {
  const a = API[key]!;
  let o: any = a.module === "rt" ? rt : sdk;
  for (const p of (a.exportName ?? key).split(".")) o = o?.[p];
  return o;
}

/** Interfaces implemented by SDK classes: members are checked on these implementation classes. */
const IMPLEMENTATION: Record<string, string> = {
  DcMotorSimple: "DcMotorImplEx",
  DcMotor: "DcMotorImplEx",
  DcMotorEx: "DcMotorImplEx",
  CRServo: "CRServoImpl",
  Servo: "ServoImpl",
  VoltageSensor: "VoltageSensorImpl",
  DigitalChannel: "DigitalChannelImpl",
  DistanceSensor: "DistanceSensorImpl",
  IMU: "BHI260IMU",
  WebcamName: "WebcamNameImpl",
  HardwareDevice: "DcMotorImplEx",
};

/** Abstract methods that user OpModes implement. */
const ABSTRACT = new Set(["LinearOpMode.runOpMode"]);

test("every manifest type is exported by the SDK or runtime", () => {
  const missing = Object.keys(API).filter((k) => API[k]!.kind !== "annotation" && resolve(k) === undefined);
  expect(missing).toEqual([]);
});

test("every manifest method exists on its implementation", () => {
  const missing: string[] = [];
  for (const [key, a] of Object.entries(API)) {
    if (a.kind === "annotation") continue;
    const target = IMPLEMENTATION[key] ? (sdk as any)[IMPLEMENTATION[key]!] : resolve(key);
    if (target === undefined) continue;
    for (const m of parseMembers(a.statics)) {
      if (m.isField) {
        if (!(m.name in target)) missing.push(`${key}.${m.name} (static field)`);
      } else if (typeof target[m.name] !== "function") missing.push(`${key}.${m.name}() (static)`);
    }
    if (a.kind === "enum") continue; // enum constants and methods are checked by the translator tests
    const proto = target.prototype;
    for (const m of parseMembers(a.members)) {
      if (m.isField) continue; // instance fields exist only on instances
      if (a.module === "rt" && proto === undefined) continue; // java.lang interfaces implemented by user code / lambdas
      if (ABSTRACT.has(`${key}.${m.name}`)) continue;
      if (!proto || typeof proto[m.name] !== "function") missing.push(`${key}.${m.name}()`);
    }
  }
  expect(missing).toEqual([]);
});
