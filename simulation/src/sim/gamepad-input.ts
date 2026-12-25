/**
 * Driver input for TELEOP: what the two gamepads do over a match, and what the drive team does
 * besides (enter NECTAR, end the match early).
 *
 * An InputSource is polled once per physics step; the Simulation writes the pads' new state into
 * the OpMode's gamepad1/gamepad2 and keeps every input it applied (Replay.inputs). Inputs are keyed
 * by physics time, which only grows, so playing a recorded list back (TimelineInput) applies each
 * one in exactly the step it was first applied: the same code then drives the same match.
 */

/** A gamepad's state as numbers: these fields of the SDK's Gamepad, in this order (buttons 0/1). */
export const PAD_AXES = ["left_stick_x", "left_stick_y", "right_stick_x", "right_stick_y", "left_trigger", "right_trigger"] as const;
export const PAD_BUTTONS = [
  "a", "b", "x", "y", "left_bumper", "right_bumper", "dpad_up", "dpad_down", "dpad_left", "dpad_right",
  "start", "back", "guide", "left_stick_button", "right_stick_button",
] as const;
export const PAD_FIELDS = [...PAD_AXES, ...PAD_BUTTONS];
export const PAD_SIZE = PAD_FIELDS.length;

export type DriverAction = "nectar" | "end";

/** One input: a pad's new state (s, PAD_FIELDS order) or a drive-team action. */
export interface InputEvent {
  /** Physics time (s) of the step it was applied in: what playback goes by. */
  tp: number;
  /** Match time (s), for people. */
  t: number;
  pad?: 1 | 2;
  s?: number[];
  action?: DriverAction;
}

export interface InputSource {
  /** Inputs to apply in the step ending at physics time tp (matchT = its match time). */
  poll(tp: number, matchT: number): Omit<InputEvent, "tp" | "t">[];
}

/** Plays a recorded input list back. */
export class TimelineInput implements InputSource {
  private i = 0;
  constructor(private readonly events: readonly InputEvent[]) {}
  poll(tp: number): Omit<InputEvent, "tp" | "t">[] {
    const out: Omit<InputEvent, "tp" | "t">[] = [];
    while (this.i < this.events.length && this.events[this.i]!.tp <= tp) {
      const { pad, s, action } = this.events[this.i++]!;
      out.push(action ? { action } : { pad, s });
    }
    return out;
  }
}

/** Writes a pad state into an SDK Gamepad object. */
export function applyPad(gp: Record<string, unknown>, s: readonly number[]): void {
  PAD_AXES.forEach((f, i) => (gp[f] = s[i] ?? 0));
  PAD_BUTTONS.forEach((f, i) => (gp[f] = (s[PAD_AXES.length + i] ?? 0) > 0.5));
}

/** A pad at rest. */
export const neutralPad = (): number[] => new Array(PAD_SIZE).fill(0);
