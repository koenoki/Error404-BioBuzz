/**
 * `bun sim camera-check`: fast vs faithful camera agreement (src/vision/check.ts).
 */
import { parseArgs } from "node:util";
import { loadRobotConfig } from "../robot/config.ts";
import { robotPath } from "./sysid.ts";
import { cameraCheck, summarizeCheck } from "../vision/check.ts";

function die(msg: string): never {
  console.error(msg);
  process.exit(1);
}

export async function cmdCameraCheck(args: string[]): Promise<void> {
  const { values } = parseArgs({
    args,
    options: {
      robot: { type: "string" },
      camera: { type: "string" },
      samples: { type: "string", default: "300" },
      seed: { type: "string", default: "1" },
      resolution: { type: "string" },
      decimation: { type: "string", default: "2" },
      lighting: { type: "string", default: "1" },
      noise: { type: "string", default: "2" },
      json: { type: "boolean", default: false },
    },
  });
  const robot = loadRobotConfig(robotPath(values.robot));
  const cfg = values.camera ? robot.cameras?.find((c) => c.name === values.camera) : robot.cameras?.[0];
  if (!cfg) die(`no camera ${values.camera ?? ""} on ${robot.name}`);
  const [w, h] = values.resolution ? values.resolution.split("x").map(Number) : [cfg.width, cfg.height];
  if (!w || !h) die("--resolution is WIDTHxHEIGHT, e.g. 640x480");
  const decimation = Number(values.decimation);
  const n = Number(values.samples);
  const t0 = performance.now();
  const samples = await cameraCheck(
    cfg,
    { samples: n, seed: Number(values.seed), width: w, height: h, lightingGain: Number(values.lighting), pixelNoise: Number(values.noise), decimation },
    (i) => {
      if (!values.json && process.stdout.isTTY && i % 20 === 0) process.stdout.write(`\r  ${i}/${n} poses`);
    },
  );
  const s = summarizeCheck(samples, cfg, decimation);
  if (values.json) {
    console.log(JSON.stringify(s, null, 2));
    return;
  }
  if (process.stdout.isTTY) process.stdout.write("\r");
  const pct = (x: number) => `${Math.round(x * 100)}%`.padStart(5);
  console.log(`${cfg.name} on ${robot.name}: ${w}x${h}, decimation ${decimation}, ${n} poses, ${s.candidates} tag candidates (${((performance.now() - t0) / 1000).toFixed(0)} s)`);
  console.log(`  detections: fast ${s.fastDetections}, faithful ${s.faithfulDetections} (ratio ${(s.fastDetections / Math.max(1, s.faithfulDetections)).toFixed(2)})`);
  console.log(`  per tag: both ${s.both}, fast only ${s.fastOnly}, faithful only ${s.faithfulOnly}, neither ${s.neither}`);
  console.log(`\n  detection rate by shortest side / (minTagPx ${cfg.minTagPx} x decimation), view angle < 50 deg:`);
  console.log("     r range       n  faithful   fast");
  for (const b of s.byR) console.log(`    ${b.lo.toFixed(1).padStart(4)}-${b.hi.toFixed(1).padEnd(5)} ${String(b.n).padStart(5)}  ${pct(b.rate)}   ${pct(b.fastRate)}`);
  console.log(`\n  detection rate by view angle (tags at least 2.5x the size threshold):`);
  console.log("     deg          n  faithful   fast");
  for (const b of s.byAngle) console.log(`    ${String(b.lo).padStart(4)}-${String(b.hi).padEnd(5)} ${String(b.n).padStart(5)}  ${pct(b.rate)}   ${pct(b.fastRate)}`);
  console.log(`\n  faithful pose error vs truth (rendered images: a lower bound for the real camera):`);
  console.log("     range in     n  |range err|  |bearing err|");
  for (const b of s.byRange)
    console.log(`    ${String(b.lo).padStart(4)}-${String(b.hi).padEnd(5)} ${String(b.n).padStart(5)}  ${b.medRangeErrPct.toFixed(2).padStart(7)} %  ${b.medBearingErrDeg.toFixed(2).padStart(8)} deg`);
}

