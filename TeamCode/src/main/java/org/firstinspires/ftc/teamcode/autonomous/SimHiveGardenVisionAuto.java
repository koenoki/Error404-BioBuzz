/*   MIT License
 *   Copyright (c) [2026] [Base 10 Assets, LLC]
 *
 *   Permission is hereby granted, free of charge, to any person obtaining a copy
 *   of this software and associated documentation files (the "Software"), to deal
 *   in the Software without restriction, including without limitation the rights
 *   to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 *   copies of the Software, and to permit persons to whom the Software is
 *   furnished to do so, subject to the following conditions:
 *
 *   The above copyright notice and this permission notice shall be included in all
 *   copies or substantial portions of the Software.
 *
 *   THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 *   IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 *   FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 *   AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 *   LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 *   OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 *   SOFTWARE.
 */

package org.firstinspires.ftc.teamcode.autonomous;

import static com.qualcomm.robotcore.hardware.DcMotor.ZeroPowerBehavior.BRAKE;

import com.qualcomm.robotcore.eventloop.opmode.Autonomous;
import com.qualcomm.robotcore.eventloop.opmode.LinearOpMode;
import com.qualcomm.robotcore.hardware.DcMotor;
import com.qualcomm.robotcore.hardware.DcMotorEx;
import com.qualcomm.robotcore.hardware.IMU;
import com.qualcomm.hardware.rev.RevHubOrientationOnRobot;
import com.qualcomm.robotcore.util.ElapsedTime;
import org.firstinspires.ftc.robotcore.external.navigation.AngleUnit;
import com.qualcomm.robotcore.hardware.PIDFCoefficients;
import com.qualcomm.robotcore.hardware.Servo;
import com.qualcomm.hardware.gobilda.GoBildaPinpointDriver;
import org.firstinspires.ftc.robotcore.external.navigation.DistanceUnit;
import org.firstinspires.ftc.robotcore.external.navigation.Pose2D;
import org.firstinspires.ftc.teamcode.mechanisms.HiveTipDetector;

@Autonomous(name = "Sim: HiveGarden Vision (tip check)", group = "ERROR404")
//@Disabled
public class SimHiveGardenVisionAuto extends LinearOpMode {

    // Declare OpMode members.
    private DcMotor leftFrontDrive = null;
    private DcMotor leftBackDrive = null;
    private DcMotor rightFrontDrive = null;
    private DcMotor rightBackDrive = null;
    private DcMotorEx pollenLauncher = null;

    // Declare gate servos as standard Servo
    private Servo nectarGate = null;
    private Servo pollenGate = null;
    private IMU imu = null;
    private DcMotor leftIntake = null;
    private DcMotor rightIntake = null;
    // where the robot is (red field frame, inches): the Pinpoint odometry computer tracks it
    private GoBildaPinpointDriver pinpoint = null;
    // the webcam watches our HIVE for a TIP (AprilTags under the CELLs)
    private final HiveTipDetector hive = new HiveTipDetector();
    private double ROUTE_POWER_NOW = 0.7;

    // ==========================================
    // TUNING VARIABLES (Easily adjust times and speeds here)
    // ==========================================
    // Launcher Settings
    public final int POLLEN_TARGET_VELOCITY = 1200;   // the team's velocity for shots from against the wall behind the HIVE
    public final double VELOCITY_TOLERANCE = 0.05;   // fire within 5 % of the target (the PIDF settles a little off it)...
    public final double SETTLED_CHANGE = 0.005;      // ...once the speed changes less than 0.5 %...
    public final double RECOVER_SECONDS = 0.15;      // ...over this long
    public final int POLLEN_SHOTS = 4;
    public final double POLLEN_MIN_GATE_VELOCITY = POLLEN_TARGET_VELOCITY * 0.90;
    public final double POLLEN_FIRE_DURATION = 4.0; // Seconds to fire pollen balls

    // Movement Speeds
    public final double DRIVE_SPEED = 0.8;
    public final double STRAFE_SPEED = 0.8; // Speed used for strafing left

    // Drive Balance Trims (Matches TeleOp to prevent drifting while driving straight)
    public final double LEFT_DRIVE_MULTIPLIER = 1.0;
    public final double RIGHT_DRIVE_MULTIPLIER = 1.0;

    // Movement Durations (Seconds)
    public final double MOVE_BACK_DURATION = 0.4;
    public final double STRAFE_LEFT_DURATION = 1.2;   // Adjust this duration to control how far it strafes left

    // Route (inches, degrees) in red's field frame: the robot starts at red-pos1 aimed at our raised
    // CELL; the blue start is the same route seen from the other side of the field. Our CELL's
    // opening faces the audience, so shots go in far more often from near the audience wall.
    // Start (team): behind our HIVE, flush against the audience wall, facing the raised CELL.
    public final double START_X = -12.75, START_Y = -63.25, START_HEADING_DEG = 90.0;
    public final double GARDEN_Y = -59.5;             // robot centre: the intake reaches the balls, the bumper clears them
    public final double GARDEN_START_X = -46.0, GARDEN_END_X = -63.0;
    public final double GARDEN_POWER = 0.3;
    public final long GARDEN_DWELL_MS = 1000;            // wait at the GARDEN end with the intakes on
    public final double RETURN_X = -18.0;             // second volley: odometry drifts after the GARDEN, keep clear of the centre line
    public final double TURN_X = -22.0;               // turn here: at the start x the corners would cross the centre line
    public final double LANE_X = -52.0;               // clear of the red-wall FLOWER
    public final double PARK_Y = 36.0;                // partly in the LOADING ZONE, not touching the wall
    public final double WALL_GAP_IN = 3.0;            // how far to back off the wall after finding it
    public final double ROUTE_POWER = 0.7;
    public final double TICKS_PER_INCH = 537.7 / (2 * Math.PI * 2.047);   // goBILDA 312 rpm, 104 mm wheels
    // Pinpoint pod offsets (inches, goBILDA convention): measure them on the robot
    public final double PINPOINT_X_POD_OFFSET = -3.0, PINPOINT_Y_POD_OFFSET = -6.5;
    public final double HIVE_LOOK_SECONDS = 0.6;      // longest look at the HIVE for a TIP
    public final double BASELINE_UNTIL_SECONDS = 1.0; // volley 1: the first POLLEN reach the HIVE later than this
    // ==========================================

    // Pollen & Nectar Gate Positions
    public final double POLLEN_GATE_CLOSED = 0.0;
    public final double POLLEN_GATE_OPEN = 0.3;
    public final double NECTAR_GATE_CLOSED = 0.0;

    @Override
    public void runOpMode() {

        // ==========================================
        // CONTROL HUB MOTORS & SERVOS
        // ==========================================
        leftFrontDrive = hardwareMap.get(DcMotor.class, "left_front_drive");   // Port 0
        leftBackDrive = hardwareMap.get(DcMotor.class, "left_back_drive");       // Port 1
        nectarGate = hardwareMap.get(Servo.class, "nectar_gate");
        nectarGate.setDirection(Servo.Direction.REVERSE);

        // ==========================================
        // EXPANSION HUB MOTORS & SERVOS
        // ==========================================
        rightFrontDrive = hardwareMap.get(DcMotor.class, "right_front_drive"); // Port 0
        rightBackDrive = hardwareMap.get(DcMotor.class, "right_back_drive");   // Port 1
        pollenLauncher = hardwareMap.get(DcMotorEx.class, "pollen_launcher");   // Port 3
        pollenGate = hardwareMap.get(Servo.class, "pollen_gate");               // Servo port
        imu = hardwareMap.get(IMU.class, "imu");
        leftIntake = hardwareMap.get(DcMotor.class, "left_intake");
        rightIntake = hardwareMap.get(DcMotor.class, "right_intake");
        leftIntake.setDirection(DcMotor.Direction.FORWARD);
        rightIntake.setDirection(DcMotor.Direction.REVERSE);
        pinpoint = hardwareMap.get(GoBildaPinpointDriver.class, "pinpoint");
        pinpoint.setOffsets(PINPOINT_X_POD_OFFSET, PINPOINT_Y_POD_OFFSET, DistanceUnit.INCH);
        pinpoint.setEncoderResolution(GoBildaPinpointDriver.GoBildaOdometryPods.goBILDA_4_BAR_POD);
        pinpoint.setEncoderDirections(GoBildaPinpointDriver.EncoderDirection.FORWARD, GoBildaPinpointDriver.EncoderDirection.FORWARD);
        pinpoint.resetPosAndIMU();
        hive.init(hardwareMap);
        imu.initialize(new IMU.Parameters(new RevHubOrientationOnRobot(
                RevHubOrientationOnRobot.LogoFacingDirection.UP, RevHubOrientationOnRobot.UsbFacingDirection.FORWARD)));

        // Drivetrain direction setup
        leftFrontDrive.setDirection(DcMotor.Direction.REVERSE);
        rightFrontDrive.setDirection(DcMotor.Direction.FORWARD);
        leftBackDrive.setDirection(DcMotor.Direction.REVERSE);
        rightBackDrive.setDirection(DcMotor.Direction.FORWARD);

        // Launcher direction setup
        pollenLauncher.setDirection(DcMotor.Direction.FORWARD);

        // Brake behavior for instant stopping on all motors
        leftFrontDrive.setZeroPowerBehavior(BRAKE);
        rightFrontDrive.setZeroPowerBehavior(BRAKE);
        leftBackDrive.setZeroPowerBehavior(BRAKE);
        rightBackDrive.setZeroPowerBehavior(BRAKE);
        pollenLauncher.setZeroPowerBehavior(BRAKE);

        // Configure launcher motors to use encoders and PIDF tuning
        pollenLauncher.setMode(DcMotor.RunMode.RUN_USING_ENCODER);
        pollenLauncher.setPIDFCoefficients(DcMotor.RunMode.RUN_USING_ENCODER, new PIDFCoefficients(40, 0, 0, 12.5));

        // Ensure gates start firmly in the closed position upon initialization
        nectarGate.setPosition(NECTAR_GATE_CLOSED);
        pollenGate.setPosition(POLLEN_GATE_CLOSED);

        for (DcMotor m : new DcMotor[]{leftFrontDrive, rightFrontDrive, leftBackDrive, rightBackDrive}) {
            m.setMode(DcMotor.RunMode.STOP_AND_RESET_ENCODER);
            m.setMode(DcMotor.RunMode.RUN_WITHOUT_ENCODER);
        }
        imu.resetYaw();

        // While waiting for START, learn which CELL of our HIVE is raised (the robot faces it)
        while (opModeInInit()) {
            hive.learnBaseline();
            telemetry.addData("Status", "Initialized. Waiting for Start.");
            telemetry.addData("HIVE camera", hive.hasBaseline() ? "sees our raised CELL" : "looking for our raised CELL...");
            telemetry.update();
            sleep(20);
        }
        waitForStart();

        if (opModeIsActive()) {

            // ==========================================
            // STEP 1: Fire the POLLEN with the gate held open, as the team code does
            // ==========================================
            pinpoint.setPosition(new Pose2D(DistanceUnit.INCH, START_X, START_Y, AngleUnit.DEGREES, START_HEADING_DEG));
            // 1. shoot the preload from the start, where the team's velocity is tuned
            pollenLauncher.setVelocity(POLLEN_TARGET_VELOCITY);
            fireVolley();
            pollenLauncher.setVelocity(0);
            // did our POLLEN (with our partner's) tip the HIVE? Then keep what we collect for TELEOP
            boolean tipped = hive.isTipped(HIVE_LOOK_SECONDS);
            telemetry.addData("HIVE after volley 1", hive.lastLook());
            telemetry.update();

            // 2. collect the GARDEN along the audience wall
            driveTo(START_X, GARDEN_Y, 90);
            driveTo(TURN_X, GARDEN_Y, 90);
            turnTo(-90);
            driveTo(GARDEN_START_X, GARDEN_Y, -90);
            leftIntake.setPower(1.0);
            rightIntake.setPower(1.0);
            double saved = ROUTE_POWER_NOW;
            ROUTE_POWER_NOW = GARDEN_POWER;
            driveTo(GARDEN_END_X, GARDEN_Y, -90);
            ROUTE_POWER_NOW = saved;
            sleep(GARDEN_DWELL_MS);   // intakes still running: let them pull in the POLLEN at the wall
            leftIntake.setPower(0);
            rightIntake.setPower(0);

            if (tipped) {
                // 3a. the HIVE already tipped: keep the POLLEN for TELEOP and go straight to park
                driveTo(LANE_X, GARDEN_Y, -90);
                turnTo(90);
            } else {
                // 3. back to the start spot (backing into the wall re-registers it) and shoot again
                pollenLauncher.setVelocity(POLLEN_TARGET_VELOCITY);
                driveTo(TURN_X, GARDEN_Y, -90);
                turnTo(90);
                driveTo(RETURN_X, GARDEN_Y, 90);
                backToWall();
                pinpoint.update();
                pinpoint.setPosition(new Pose2D(DistanceUnit.INCH, pinpoint.getPosX(DistanceUnit.INCH), START_Y, AngleUnit.DEGREES, fieldHeading()));
                turnTo(START_HEADING_DEG);
                // facing the HIVE again: look once more (our partner may have tipped it meanwhile)
                if (hive.isTipped(HIVE_LOOK_SECONDS)) {
                    telemetry.addData("HIVE before volley 2", hive.lastLook());
                    telemetry.update();
                } else {
                    fireVolley();
                    sleep(250); // let the gate close before moving
                }
                pollenLauncher.setVelocity(0);
                pollenGate.setPosition(POLLEN_GATE_CLOSED);
                driveTo(RETURN_X, GARDEN_Y, 90);
            }

            // 4. park partly in the LOADING ZONE, off the wall
            driveTo(LANE_X, GARDEN_Y, 90);
            driveTo(LANE_X, PARK_Y, 90);
            strafeToWall();
            driveInches(0, -WALL_GAP_IN, 90);
            stopDrive();

            telemetry.addData("Autonomous Step", "Complete");
            telemetry.update();
        }
        hive.stop();
    }

    // ==========================================
    // HELPER METHODS
    // ==========================================

    // Applies balance multipliers so straight/strafe driving doesn't drift unevenly
    private void setDrivePower(double lf, double rf, double lb, double rb) {
        leftFrontDrive.setPower(lf * LEFT_DRIVE_MULTIPLIER);
        rightFrontDrive.setPower(rf * RIGHT_DRIVE_MULTIPLIER);
        leftBackDrive.setPower(lb * LEFT_DRIVE_MULTIPLIER);
        rightBackDrive.setPower(rb * RIGHT_DRIVE_MULTIPLIER);
    }

    /** Field heading (degrees from the field +X axis, CCW), from the IMU and the start heading. */
    private double fieldHeading() {
        return START_HEADING_DEG + imu.getRobotYawPitchRollAngles().getYaw(AngleUnit.DEGREES);
    }

    private static double wrap(double deg) {
        while (deg > 180) deg -= 360;
        while (deg <= -180) deg += 360;
        return deg;
    }

    /**
     * Fires the stored POLLEN the way AutonomousUseThisCode does: once the flywheel reaches 90 % of
     * the target, open the gate and keep it open for POLLEN_FIRE_DURATION while the balls feed
     * through and the flywheel slows, then close it.
     */
    private void fireVolley() {
        ElapsedTime fireTimer = new ElapsedTime();
        boolean gateOpened = false;
        while (opModeIsActive() && fireTimer.seconds() < POLLEN_FIRE_DURATION) {
            // the camera may still have been opening in INIT: until the first POLLEN can reach
            // the HIVE, keep learning which CELL is raised
            if (!hive.hasBaseline() && fireTimer.seconds() < BASELINE_UNTIL_SECONDS) hive.learnBaseline();
            pollenLauncher.setVelocity(POLLEN_TARGET_VELOCITY);
            if (!gateOpened && pollenLauncher.getVelocity() >= POLLEN_MIN_GATE_VELOCITY) {
                pollenGate.setPosition(POLLEN_GATE_OPEN);
                gateOpened = true;
            }
            telemetry.addData("Autonomous Step", "Firing Pollen Launcher");
            telemetry.addData("Velocity", pollenLauncher.getVelocity());
            telemetry.addData("Gate Open", gateOpened);
            telemetry.update();
        }
        pollenGate.setPosition(POLLEN_GATE_CLOSED);
        sleep(250); // let the gate close
    }

    /**
     * Drives to a field position (red frame, inches) holding a field heading, steering by the
     * Pinpoint's position, slowing down near the end.
     */
    private void driveTo(double x, double y, double headingDeg) {
        pinpoint.update();
        double dist0 = Math.hypot(x - pinpoint.getPosX(DistanceUnit.INCH), y - pinpoint.getPosY(DistanceUnit.INCH));
        ElapsedTime t = new ElapsedTime();
        double limit = 1.5 + dist0 / 25.0;
        while (opModeIsActive() && t.seconds() < limit) {
            pinpoint.update();
            double ex = x - pinpoint.getPosX(DistanceUnit.INCH), ey = y - pinpoint.getPosY(DistanceUnit.INCH);
            double dist = Math.hypot(ex, ey);
            if (dist < 0.5) break;
            double h = Math.toRadians(fieldHeading());
            double ef = ex * Math.cos(h) + ey * Math.sin(h), el = -ex * Math.sin(h) + ey * Math.cos(h);
            double speed = Math.min(ROUTE_POWER_NOW, 0.15 + dist * 0.05);
            double f = ef / dist * speed, l = el / dist * speed;
            double turn = Math.max(-0.3, Math.min(0.3, wrap(headingDeg - fieldHeading()) * 0.03));
            setDrivePower(f - l - turn, f + l + turn, f + l - turn, f - l + turn);
        }
        stopDrive();
        sleep(100);
    }

    /** Strafes left (toward our alliance wall when facing up-field) until the wheels stop turning. */
    private void strafeToWall() {
        ElapsedTime t = new ElapsedTime();
        ElapsedTime still = new ElapsedTime();
        int last = rightFrontDrive.getCurrentPosition();
        while (opModeIsActive() && t.seconds() < 3) {
            double turn = Math.max(-0.3, Math.min(0.3, wrap(90 - fieldHeading()) * 0.03));
            double l = 0.35;
            setDrivePower(-l - turn, l + turn, l - turn, -l + turn);
            int now = rightFrontDrive.getCurrentPosition();
            if (Math.abs(now - last) > 2) still.reset();
            last = now;
            if (t.seconds() > 0.4 && still.seconds() > 0.25) break;
            sleep(20);
        }
        stopDrive();
        sleep(100);
    }

    /** Backs up (holding the start heading) until the robot stops against the wall. */
    private void backToWall() {
        ElapsedTime t = new ElapsedTime();
        ElapsedTime still = new ElapsedTime();
        int last = rightFrontDrive.getCurrentPosition();
        while (opModeIsActive() && t.seconds() < 2.5) {
            double turn = Math.max(-0.3, Math.min(0.3, wrap(START_HEADING_DEG - fieldHeading()) * 0.03));
            double f = -0.3;
            setDrivePower(f - turn, f + turn, f - turn, f + turn);
            int now = rightFrontDrive.getCurrentPosition();
            if (Math.abs(now - last) > 2) still.reset();
            last = now;
            if (t.seconds() > 0.4 && still.seconds() > 0.25) break;
            sleep(20);
        }
        stopDrive();
        sleep(100);
    }

    /** Turns in place to a field heading. */
    private void turnTo(double headingDeg) {
        ElapsedTime t = new ElapsedTime();
        while (opModeIsActive() && t.seconds() < 3) {
            double err = wrap(headingDeg - fieldHeading());
            if (Math.abs(err) < 1.5) break;
            double turn = Math.max(-0.5, Math.min(0.5, err * 0.02));
            if (Math.abs(turn) < 0.12) turn = Math.signum(turn) * 0.12;
            setDrivePower(-turn, turn, -turn, turn);
        }
        stopDrive();
        sleep(100);
    }

    /**
     * Drives a robot-relative distance (forward, left; inches) by the wheel encoders, holding a
     * field heading with the IMU, slowing down near the end.
     */
    private void driveInches(double forwardIn, double leftIn, double holdHeadingDeg) {
        int lf0 = leftFrontDrive.getCurrentPosition(), rf0 = rightFrontDrive.getCurrentPosition();
        int lb0 = leftBackDrive.getCurrentPosition(), rb0 = rightBackDrive.getCurrentPosition();
        ElapsedTime t = new ElapsedTime();
        double limit = 1.5 + (Math.abs(forwardIn) + Math.abs(leftIn)) / 25.0;
        while (opModeIsActive() && t.seconds() < limit) {
            double lf = leftFrontDrive.getCurrentPosition() - lf0, rf = rightFrontDrive.getCurrentPosition() - rf0;
            double lb = leftBackDrive.getCurrentPosition() - lb0, rb = rightBackDrive.getCurrentPosition() - rb0;
            double fwdDone = (lf + rf + lb + rb) / 4 / TICKS_PER_INCH;
            double leftDone = (-lf + rf + lb - rb) / 4 / TICKS_PER_INCH;
            double ef = forwardIn - fwdDone, el = leftIn - leftDone;
            double dist = Math.hypot(ef, el);
            if (dist < 0.5) break;
            double speed = Math.min(ROUTE_POWER_NOW, 0.15 + dist * 0.05);
            double f = ef / dist * speed, l = el / dist * speed;
            double turn = Math.max(-0.3, Math.min(0.3, wrap(holdHeadingDeg - fieldHeading()) * 0.03));
            setDrivePower(f - l - turn, f + l + turn, f + l - turn, f - l + turn);
        }
        stopDrive();
        sleep(100);
    }

    // Stops all drivetrain motors safely
    private void stopDrive() {
        leftFrontDrive.setPower(0);
        rightFrontDrive.setPower(0);
        leftBackDrive.setPower(0);
        rightBackDrive.setPower(0);
    }
}