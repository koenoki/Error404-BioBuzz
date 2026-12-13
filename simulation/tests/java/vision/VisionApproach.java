package vision;

import android.util.Size;

import com.qualcomm.robotcore.eventloop.opmode.Autonomous;
import com.qualcomm.robotcore.eventloop.opmode.LinearOpMode;
import com.qualcomm.robotcore.hardware.DcMotor;
import com.qualcomm.robotcore.hardware.DcMotorSimple;
import com.qualcomm.robotcore.util.ElapsedTime;

import org.firstinspires.ftc.robotcore.external.hardware.camera.WebcamName;
import org.firstinspires.ftc.robotcore.external.navigation.AngleUnit;
import org.firstinspires.ftc.robotcore.external.navigation.DistanceUnit;
import org.firstinspires.ftc.vision.VisionPortal;
import org.firstinspires.ftc.vision.apriltag.AprilTagDetection;
import org.firstinspires.ftc.vision.apriltag.AprilTagProcessor;
import org.firstinspires.ftc.vision.apriltag.AprilTagSingleDetection;

/**
 * Vision-driven auto: turn until a tag of our raised CELL is seen, then drive at it, steering on
 * its bearing, and stop at a set range. Spins fast first (motion blur should hide the tags).
 */
@Autonomous(name = "Vision approach")
public class VisionApproach extends LinearOpMode {
    static final int TAG = 35;            // RedAudienceCell
    // the cell tags face down from ~50 in up: closer than this they leave the top of the image
    static final double STOP_RANGE = 50;  // in

    DcMotor lf, rf, lb, rb;

    void drive(double fwd, double turn) {
        lf.setPower(fwd - turn);
        lb.setPower(fwd - turn);
        rf.setPower(fwd + turn);
        rb.setPower(fwd + turn);
    }

    AprilTagDetection find(AprilTagProcessor tags) {
        for (AprilTagDetection d : tags.getDetections())
            if (d instanceof AprilTagSingleDetection && ((AprilTagSingleDetection) d).id == TAG && d.metadata != null) return d;
        return null;
    }

    @Override
    public void runOpMode() {
        lf = hardwareMap.get(DcMotor.class, "left_front_drive");
        rf = hardwareMap.get(DcMotor.class, "right_front_drive");
        lb = hardwareMap.get(DcMotor.class, "left_back_drive");
        rb = hardwareMap.get(DcMotor.class, "right_back_drive");
        lf.setDirection(DcMotorSimple.Direction.REVERSE);
        lb.setDirection(DcMotorSimple.Direction.REVERSE);
        for (DcMotor m : new DcMotor[]{lf, rf, lb, rb}) m.setZeroPowerBehavior(DcMotor.ZeroPowerBehavior.BRAKE);

        AprilTagProcessor tags = new AprilTagProcessor.Builder()
                .setOutputUnits(DistanceUnit.INCH, AngleUnit.DEGREES)
                .build();
        VisionPortal portal = new VisionPortal.Builder()
                .setCamera(hardwareMap.get(WebcamName.class, "Webcam 1"))
                .setCameraResolution(new Size(640, 480))
                .addProcessor(tags)
                .build();

        waitForStart();
        ElapsedTime t = new ElapsedTime();

        // 1. a fast spin: count frames in which the tag decodes
        int fastSeen = 0, frames = 0;
        drive(0, 1.0);
        while (opModeIsActive() && t.seconds() < 2.0) {
            if (t.seconds() > 0.5) {   // at speed
                frames++;
                if (find(tags) != null) fastSeen++;
            }
            sleep(20);
        }
        drive(0, 0);
        sleep(500);
        System.out.printf("fast %d/%d%n", fastSeen, frames);

        // 2. search slowly
        AprilTagDetection d = find(tags);
        while (opModeIsActive() && d == null && t.seconds() < 15) {
            drive(0, 0.18);
            sleep(20);
            d = find(tags);
        }
        drive(0, 0);
        if (d == null) {
            System.out.println("lost");
            return;
        }
        System.out.printf("locked t=%.1f range=%.1f bearing=%.1f%n", t.seconds(), d.ftcPose.range, d.ftcPose.bearing);

        // 3. approach, steering on bearing; coast through dropouts briefly
        ElapsedTime sinceSeen = new ElapsedTime();
        double range = d.ftcPose.range;
        while (opModeIsActive() && t.seconds() < 28) {
            d = find(tags);
            if (d != null) {
                sinceSeen.reset();
                range = d.ftcPose.range;
                if (range <= STOP_RANGE) break;
                double fwd = Math.min(0.4, 0.02 * (range - STOP_RANGE) + 0.1);
                drive(fwd, 0.015 * d.ftcPose.bearing);
            } else if (sinceSeen.seconds() > 0.3) {
                drive(0, 0);
            }
            sleep(10);
        }
        drive(0, 0);
        sleep(300);
        System.out.printf("arrived range=%.1f t=%.1f%n", range, t.seconds());
        portal.close();
    }
}
