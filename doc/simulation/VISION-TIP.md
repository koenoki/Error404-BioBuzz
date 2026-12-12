# Seeing a HIVE TIP with the camera

`SimHiveGardenVisionAuto` is `SimHiveGardenAuto` (HiveGarden safe route, team firing pattern) with
a webcam and a goBILDA Pinpoint:

1. Shoots its 4 preloaded POLLEN from behind our HIVE, as before.
2. **Looks at the HIVE.** If it has tipped (our POLLEN, with our partner's, did it), the robot
   collects the GARDEN POLLEN and **goes straight to park, keeping them** for TELEOP.
3. Otherwise it collects, comes back to the shooting spot, **looks again** (our partner may have
   tipped it in the meantime), and shoots the collected POLLEN only if it is still up.

The Pinpoint gives the robot its position on the field, so `driveTo` steers to field coordinates
instead of counting wheel encoder ticks (mecanum wheels slip; the Pinpoint's unpowered pods do not).

## What the camera sees

![Camera frames from behind the red HIVE](images/camera-hive-tip.png)

Frames from the simulator's faithful camera (rendered images decoded by the real AprilTag 3
library, as the FTC SDK does), from the shooting spot behind the red HIVE:

- **Not tipped** (top): both CELLs' tags are in view: the raised CELL's (34-37, green) about
  50 in above the floor, the lowered CELL's (30-33, orange) about 35 in.
- **Tipping** (bottom left): the CELL floors swing toward the far end and the tags turn away.
- **Tipped** (bottom right): every tag of the HIVE faces the far end of the field. From the
  shooting spots behind the HIVE (where the robot looks) the camera sees none of them.

To watch it in any replay, open the viewer's camera panel (`bun sim view`, ⤢ for the large view):
it draws the camera's view at every moment with the decoded tags outlined.

So a TIP shows up as the raised CELL's tags disappearing. To tell that apart from a camera that
does not work, the robot first proves it can see them.

## How `HiveTipDetector` decides

`TeamCode/.../mechanisms/HiveTipDetector.java`:

- **Height of a tag** from its `ftcPose` (relative to the camera) and the camera mount:
  `height = CAMERA_HEIGHT_IN + y·sin(pitch) + z·cos(pitch)`. It does not depend on where the robot
  is. Tags above 42.5 in belong to a raised CELL (the HIVE pivot is 44 in up).
- **Baseline** (`learnBaseline()`, in the INIT loop and during the first second of the first
  volley, before any POLLEN reaches the HIVE): which CELL is raised. Needs 3 frames.
- **Look** (`isTipped(0.6)`): reads fresh frames for up to 0.6 s.
  - The baseline CELL's tags are high: **not tipped** (returns at once, usually on the first frame).
  - The other CELL of the same HIVE is high: **tipped**.
  - No tag of the HIVE in at least 8 frames: **tipped**.
  - No baseline (camera never saw the HIVE) or too few frames: **not tipped**, so the autonomous
    does exactly what `SimHiveGardenAuto` does.
- It works for either alliance with no setting: it learns whichever HIVE is in front of it.

A look taken while the HIVE is still swinging (the TIP takes about 1.1 s) can still see the
raised CELL's tags high and answer "not tipped"; the second look, before the second volley,
catches it.

## On the robot

Hardware configuration names: `Webcam 1` (already used by `AprilTagWebcam`) and `pinpoint`
(goBILDA Pinpoint on an I2C port). Measure and set:

| Constant | Where | Simulator value (estimate) |
| --- | --- | --- |
| `CAMERA_HEIGHT_IN`, `CAMERA_PITCH_DEG` | `HiveTipDetector` | 9.0 in, 35 deg up |
| `PINPOINT_X_POD_OFFSET`, `PINPOINT_Y_POD_OFFSET` | the autonomous | -3.0 in, -6.5 in |
| encoder directions | the autonomous | FORWARD, FORWARD (check that x grows driving forward and y grows strafing left) |

The camera must see the HIVE's raised CELL from the start position (the simulator's camera does,
with the tags in the top half of the image). Check on the field in INIT: telemetry `HIVE camera`
reads `sees our raised CELL`. After the first volley it shows what the look found.

## Simulator support added for this

- `configs/robots/starter-bot-vision.yaml`: starter bot + Pinpoint.
- Alliance partner: `bun sim run ... --partner 3@2,4@15`, and the `partner` / `partner-heldout`
  scenario sets (`train` has no partner). The raised CELL starts with 3 NECTAR, so the 3rd launched POLLEN
  tips it (FIRST's field check; see the README's "When a CELL tips"): our first volley tips it on
  its own whenever 3 of its 4 POLLEN go in, and the partner's POLLEN make that likelier.
- Results report `heldAtAutoEnd` (elements carried into TELEOP) and `partnerScored`.
- INIT loops (`while (opModeInInit())`) now get START as on the field.
- Tests: `simulation/tests/hive-tip.test.ts`.
