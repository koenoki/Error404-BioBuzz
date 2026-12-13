package org.firstinspires.ftc.teamcode.mechanisms;

import android.util.Size;
import com.qualcomm.robotcore.hardware.HardwareMap;
import com.qualcomm.robotcore.util.ElapsedTime;
import org.firstinspires.ftc.robotcore.external.hardware.camera.WebcamName;
import org.firstinspires.ftc.robotcore.external.navigation.AngleUnit;
import org.firstinspires.ftc.robotcore.external.navigation.DistanceUnit;
import org.firstinspires.ftc.vision.VisionPortal;
import org.firstinspires.ftc.vision.apriltag.AprilTagDetection;
import org.firstinspires.ftc.vision.apriltag.AprilTagGameDatabase;
import org.firstinspires.ftc.vision.apriltag.AprilTagProcessor;
import org.firstinspires.ftc.vision.apriltag.AprilTagSingleDetection;

import java.util.List;

/**
 * Tells whether the HIVE in front of the robot has tipped, from the AprilTags under its CELLs.
 *
 * Each CELL has 4 tags on its underside (IDs 30-33, 34-37, 38-41, 42-45, one group per CELL).
 * From behind a HIVE, looking at its raised CELL, the camera sees the tags of both CELLs of that
 * HIVE: the raised CELL's about 50 in above the floor, the lowered CELL's about 35 in. When the
 * HIVE tips, every one of its tags turns to face the other end of the field and the camera sees
 * none of them.
 *
 * So: during INIT, learnBaseline() finds which CELL is raised (this also proves the camera works).
 * Later, isTipped() looks again: that CELL's tags still high = not tipped; the other CELL of the
 * same HIVE high, or no tag of that HIVE in a whole look = tipped. Without a baseline (camera not
 * working in INIT) isTipped() always answers false, so the autonomous does what it did before.
 *
 * The height of a tag comes from its ftcPose (relative to the camera) and the camera mount, so it
 * does not depend on where the robot is. Measure CAMERA_HEIGHT_IN and CAMERA_PITCH_DEG on the
 * robot: a few degrees of error is fine (the two CELLs' tags are ~15 in apart in height).
 */
public class HiveTipDetector {
    /** Lens height above the floor (in) and upward tilt (deg) of "Webcam 1". */
    public static final double CAMERA_HEIGHT_IN = 9.0;
    public static final double CAMERA_PITCH_DEG = 35.0;
    /** Tags higher than this belong to a raised CELL (the HIVE pivot is 44 in up). */
    public static final double RAISED_MIN_HEIGHT_IN = 42.5;
    /** A look must process at least this many camera frames before it can call the HIVE tipped. */
    public static final int MIN_FRAMES_FOR_TIP = 8;

    private AprilTagProcessor aprilTag;
    private VisionPortal visionPortal;
    /** CELL (0-3: tags 30-33, 34-37, 38-41, 42-45) seen raised during INIT, or -1. */
    private int baselineCell = -1;
    private int baselineSightings = 0;
    private String lastLook = "no look yet";

    public void init(HardwareMap hwMap) {
        aprilTag = new AprilTagProcessor.Builder()
                .setOutputUnits(DistanceUnit.INCH, AngleUnit.DEGREES)
                .setTagLibrary(AprilTagGameDatabase.getCurrentGameTagLibrary())
                .build();
        visionPortal = new VisionPortal.Builder()
                .setCamera(hwMap.get(WebcamName.class, "Webcam 1"))
                .setCameraResolution(new Size(640, 480))
                .addProcessor(aprilTag)
                .build();
    }

    /** Call in every INIT loop while the robot sits at its start, facing its HIVE's raised CELL. */
    public void learnBaseline() {
        List<AprilTagDetection> dets = aprilTag.getFreshDetections();
        if (dets == null) return;
        int cell = raisedCell(dets);
        if (cell < 0) return;
        if (cell == baselineCell) {
            baselineSightings++;
        } else {
            baselineCell = cell;
            baselineSightings = 1;
        }
    }

    /** True once the raised CELL has been seen in a few frames. */
    public boolean hasBaseline() {
        return baselineCell >= 0 && baselineSightings >= 3;
    }

    /**
     * Looks at the HIVE for up to maxSeconds (the robot must face it, as at the start) and says
     * whether it has tipped since INIT. Returns as soon as the answer is certain.
     */
    public boolean isTipped(double maxSeconds) {
        if (!hasBaseline()) {
            lastLook = "no baseline from INIT: assume not tipped";
            return false;
        }
        int otherCell = baselineCell ^ 1;   // the other CELL of the same HIVE (30-33 <-> 34-37, 38-41 <-> 42-45)
        int frames = 0;
        ElapsedTime t = new ElapsedTime();
        while (t.seconds() < maxSeconds) {
            List<AprilTagDetection> dets = aprilTag.getFreshDetections();
            if (dets == null) continue;   // no new frame yet
            frames++;
            int cell = raisedCell(dets);
            if (cell == baselineCell) {
                lastLook = "raised CELL still up after " + frames + " frames: not tipped";
                return false;
            }
            if (cell == otherCell) {
                lastLook = "the other CELL is up: tipped";
                return true;
            }
        }
        boolean tipped = frames >= MIN_FRAMES_FOR_TIP;
        lastLook = frames + " frames without our HIVE's tags: " + (tipped ? "tipped" : "too few frames, assume not tipped");
        return tipped;
    }

    /** What the last look found, for telemetry. */
    public String lastLook() {
        return lastLook;
    }

    public void stop() {
        if (visionPortal != null) visionPortal.close();
    }

    /** The CELL (0-3) whose tags are seen highest above a raised CELL's height, or -1. */
    private int raisedCell(List<AprilTagDetection> dets) {
        double pitch = Math.toRadians(CAMERA_PITCH_DEG);
        int best = -1;
        double bestHeight = RAISED_MIN_HEIGHT_IN;
        for (AprilTagDetection det : dets) {
            // SDK 12: the tag id is on single-tag detections (a cluster has none)
            if (!(det instanceof AprilTagSingleDetection)) continue;
            AprilTagSingleDetection d = (AprilTagSingleDetection) det;
            if (d.id < 30 || d.id > 45 || d.ftcPose == null) continue;
            // ftcPose: y = out of the lens, z = up in the image; tilt them back to the floor's vertical
            double height = CAMERA_HEIGHT_IN + d.ftcPose.y * Math.sin(pitch) + d.ftcPose.z * Math.cos(pitch);
            if (height > bestHeight) {
                bestHeight = height;
                best = (d.id - 30) / 4;
            }
        }
        return best;
    }
}
