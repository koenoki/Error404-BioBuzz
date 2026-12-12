/** `bun sim hive-check`: runs the HIVE tip checks (FIRST's field check, team data) on a tip model. */
import { parseArgs } from "node:util";
import { HIVE } from "../field/spec.ts";
import { ELEMENT } from "../field/spec.ts";
import { SHOT_SPEED_MS, TIP_CHECKS, TOSS_SPEED_MS, landingKickKg, runTipCheck, stepSpeed, type TipModel } from "../field/tip.ts";
import { parseTipThreshold } from "../sim/scenario.ts";

export function describeTipChecks(model: TipModel, speeds: { tossMs?: number; shotMs?: number } = {}): { text: string; pass: boolean } {
  const g = (kg: number) => `${(kg * 1000).toFixed(1)} g`;
  const lines = [
    `HIVE: holds ${g(model.holdKg)} set in gently; a landing POLLEN adds ${g(landingKickKg(model, ELEMENT.pollen.massKg, speeds.tossMs ?? TOSS_SPEED_MS))} tossed (${speeds.tossMs ?? TOSS_SPEED_MS} m/s), ${g(landingKickKg(model, ELEMENT.pollen.massKg, speeds.shotMs ?? SHOT_SPEED_MS))} shot (${speeds.shotMs ?? SHOT_SPEED_MS} m/s)`,
  ];
  let all = true;
  for (const c of TIP_CHECKS) {
    const r = runTipCheck(model, c, speeds);
    all &&= r.pass;
    lines.push(`  ${r.pass ? "PASS" : "FAIL"}  ${c.name}  (${c.source})`);
    c.steps.forEach((st, i) => {
      const s = r.steps[i]!;
      const ok = s.tipped === st.expectTip;
      const what = `${st.how} ${st.n} ${st.kind === "pollen" ? "POLLEN" : "NECTAR"}${st.how === "place" ? "" : ` at ${stepSpeed(st.how, speeds)} m/s`}`;
      lines.push(`        ${ok ? "ok " : "BAD"} ${what.padEnd(26)} -> ${s.tipped ? `tipped (ball ${s.atBall})` : "no tip"}, load ${g(s.loadKg)}; expected ${st.expectTip ? "tip" : "no tip"}`);
    });
  }
  return { text: lines.join("\n"), pass: all };
}

export function cmdHiveCheck(argv: string[]): void {
  const { values } = parseArgs({
    args: argv,
    options: { tip: { type: "string" }, kick: { type: "string" }, toss: { type: "string" }, shot: { type: "string" } },
  });
  const model: TipModel = {
    holdKg: values.tip ? parseTipThreshold(values.tip) : HIVE.tipMassKg,
    kickKg: values.kick !== undefined ? Number(values.kick) : HIVE.tipKickKg,
  };
  const speeds = { tossMs: values.toss ? Number(values.toss) : undefined, shotMs: values.shot ? Number(values.shot) : undefined };
  const r = describeTipChecks(model, speeds);
  console.log(r.text);
  if (!r.pass) process.exit(1);
}
