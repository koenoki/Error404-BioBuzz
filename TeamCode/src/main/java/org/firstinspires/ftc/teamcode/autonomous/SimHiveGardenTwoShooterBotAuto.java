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
import org.firstinspires.ftc.teamcode.mechanisms.BallCounter;

@Autonomous(name = "Sim: Hive Garden (two-shooter-bot)", group = "ERROR404")
//@Disabled
public class SimHiveGardenTwoShooterBotAuto extends LinearOpMode {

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
    // two-shooter-bot: counts the balls on the sorter's slopes, so the intake stops at 4 (G407)
    private final BallCounter balls = new BallCounter();
    private boolean intakeOn = false;
    // where the robot should be now (red field frame, inches), updated by each move
    private double estX, estY;
    private double ROUTE_POWER_NOW = 0.7;
    // match clock (from START) and the time after which fireVolley stops, to leave time to park
    private final ElapsedTime matchTime = new ElapsedTime();
    private double volleyDeadlineS = Double.MAX_VALUE;

    // ==========================================
    // TUNING VARIABLES (Easily adjust times and speeds here)
    // ==========================================
    // Launcher Settings
    public final int POLLEN_TARGET_VELOCITY = 1125;   // two-shooter-bot: steady-speed shots, best of 1100-1250 on train (1100-1150 score the same)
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
    // two-shooter-bot is an 18 in cube: flush against the wall its centre is 9 in out. Its shooters face
    // the HIVE and its intake the wall behind it, so it never turns: the GARDEN pass strafes along
    // the wall with the intake over the balls.
    public final double START_X = -12.75, START_Y = -63.0, START_HEADING_DEG = 90.0;
    public final double GARDEN_Y = -59.5;             // robot centre: the back intake reaches the balls against the wall
    public final double GARDEN_DWELL_S = 1.0;         // intake on at the GARDEN end, for the last ball
    public final double GARDEN_START_X = -46.0, GARDEN_END_X = -63.0;
    public final double GARDEN_POWER = 0.3;
    public final double RETURN_X = -18.0;             // second volley: odometry drifts after the GARDEN, keep clear of the centre line
    public final double TURN_X = -22.0;               // turn here: at the start x the corners would cross the centre line
    public final double LANE_X = -52.0;               // clear of the red-wall FLOWER
    // The LOADING ZONE runs y 25-48 along our alliance wall: park in its audience half (robot y 17-35)
    // so our alliance partner can park in the far half (y 36.5-48) too.
    // Dead reckoning drifts several inches over the 85 in from the audience wall, so the robot first
    // drives into the far wall (resets y) and parks from there, 37 in back.
    public final double PARK_Y = 26.5;                // partly in the LOADING ZONE, not touching the wall (lands ~1.5 in short)
    public final double FAR_APPROACH_Y = 56.0;        // drive here, then creep into the far wall
    public final double PARK_POWER = 0.8;             // the park legs are long
    public final double FAR_WALL_Y = 63.0;            // robot centre flush against the far wall (18 in robot)
    public final double STALL_TPS = 250;              // wheel ticks/s under which a wall bump has stopped (~30 % of free speed)
    public final double WALL_GAP_IN = 3.0;            // how far to back off the wall after finding it
    public final double ROUTE_POWER = 0.7;
    public final double TICKS_PER_INCH = 537.7 / (2 * Math.PI * 2.047);   // goBILDA 312 rpm, 104 mm wheels
    // Parking is worth 5 (PARK) + 3 (LEAVE): the second volley stops firing at this match time so the
    // park leg (in the simulator at most 11.5 s from the last shot, via the far wall, to the LOADING
    // ZONE) always finishes before AUTO ends at 30 s. A normal run fires its last shot by about 17 s.
    public final double PARK_LEG_S = 11.5;
    public final double LAST_SHOT_BY_S = 30.0 - PARK_LEG_S - 0.5;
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
        balls.build(hardwareMap);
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
        telemetry.addData("Status", "Initialized. Waiting for Start.");
        telemetry.update();

        waitForStart();
        matchTime.reset();

        if (opModeIsActive()) {

            // ==========================================
            // STEP 1: Fire the POLLEN one ball at a time, each at a recovered flywheel speed
            // ==========================================
            estX = START_X;
            estY = START_Y;
            // 1. shoot the preload from the start, where the team's velocity is tuned
            pollenLauncher.setVelocity(POLLEN_TARGET_VELOCITY);
            fireVolley();
            pollenLauncher.setVelocity(0);

            // 2. collect the GARDEN along the audience wall, backwards: the intake faces the wall
            driveTo(START_X, GARDEN_Y, 90);
            driveTo(GARDEN_START_X, GARDEN_Y, 90);
            intakeOn = true;
            double saved = ROUTE_POWER_NOW;
            ROUTE_POWER_NOW = GARDEN_POWER;
            driveTo(GARDEN_END_X, GARDEN_Y, 90);
            ROUTE_POWER_NOW = saved;
            ElapsedTime dwell = new ElapsedTime();
            while (opModeIsActive() && dwell.seconds() < GARDEN_DWELL_S) {
                serviceIntake();
                sleep(20);
            }
            intakeOn = false;
            leftIntake.setPower(0);
            rightIntake.setPower(0);

            // 3. back to the start spot (backing into the wall re-registers it) and shoot again
            pollenLauncher.setVelocity(POLLEN_TARGET_VELOCITY);
            driveTo(RETURN_X, GARDEN_Y, 90);
            backToWall();
            estX = RETURN_X;
            estY = START_Y;
            turnTo(START_HEADING_DEG);
            volleyDeadlineS = LAST_SHOT_BY_S;   // always leave time to park
            fireVolley();
            sleep(250); // let the gate close before moving
            pollenLauncher.setVelocity(0);
            pollenGate.setPosition(POLLEN_GATE_CLOSED);

            // 4. park in the audience half of the LOADING ZONE, off the wall (always: PARK 5 + LEAVE 3)
            ROUTE_POWER_NOW = PARK_POWER;
            driveTo(RETURN_X, GARDEN_Y, 90);
            driveTo(LANE_X, GARDEN_Y, 90);
            driveTo(LANE_X, FAR_APPROACH_Y, 90);
            wallBump(0.3);
            estY = FAR_WALL_Y;
            driveTo(LANE_X, PARK_Y, 90);
            strafeToWall();
            driveInches(0, -WALL_GAP_IN, 90);
            stopDrive();

            telemetry.addData("Autonomous Step", "Complete");
            telemetry.update();
        }
    }

    // ==========================================
    // HELPER METHODS
    // ==========================================

    /**
     * While collecting: runs the intake only while the slopes hold fewer than 4 balls. A ball
     * already on its way when the 4th was counted shows up as a 5th: drop it out of the POLLEN
     * shooter at once (the flywheel is off, so it rolls out in front), a MOMENTARY 5th only.
     */
    private void serviceIntake() {
        if (!intakeOn) return;
        balls.update();
        double power = balls.roomForMore() ? 1.0 : 0.0;
        leftIntake.setPower(power);
        rightIntake.setPower(power);
        if (balls.overLimit() && balls.pollen() > 0) {
            pollenGate.setPosition(POLLEN_GATE_OPEN);
            sleep(400);
            pollenGate.setPosition(POLLEN_GATE_CLOSED);
        }
        telemetry.addData("Balls", "POLLEN %d, NECTAR %d", balls.pollen(), balls.nectar());
    }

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
     * Fires stored POLLEN one ball at a time at a settled flywheel speed; stops after POLLEN_SHOTS,
     * or when opening the gate launches nothing (empty), or at volleyDeadlineS (time to park).
     */
    private void fireVolley() {
        int fired = 0;
        ElapsedTime steady = new ElapsedTime();
        ElapsedTime fireTimer = new ElapsedTime();
        double settledAt = pollenLauncher.getVelocity();
        while (opModeIsActive() && fired < POLLEN_SHOTS && fireTimer.seconds() < 12
                && matchTime.seconds() < volleyDeadlineS) {
            double v = pollenLauncher.getVelocity();
            if (Math.abs(v - POLLEN_TARGET_VELOCITY) > VELOCITY_TOLERANCE * POLLEN_TARGET_VELOCITY
                    || Math.abs(v - settledAt) > SETTLED_CHANGE * POLLEN_TARGET_VELOCITY) {
                steady.reset();
                settledAt = v;
            }
            if (steady.seconds() >= RECOVER_SECONDS) {
                // open until the flywheel slows (a ball went through), then close at once
                double before = v;
                pollenGate.setPosition(POLLEN_GATE_OPEN);
                ElapsedTime open = new ElapsedTime();
                while (opModeIsActive() && open.seconds() < 0.6 && pollenLauncher.getVelocity() > before * 0.96) {
                    idle();
                }
                pollenGate.setPosition(POLLEN_GATE_CLOSED);
                if (pollenLauncher.getVelocity() > before * 0.96) break;   // nothing went through: empty
                fired++;
                steady.reset();
            }
            telemetry.addData("Autonomous Step", "Firing Pollen %d/%d", fired + 1, POLLEN_SHOTS);
            telemetry.addData("Velocity", v);
            telemetry.update();
        }
        sleep(250); // let the gate close
    }

    /** Drives to a field position (red frame) holding a field heading, from the current estimate. */
    private void driveTo(double x, double y, double headingDeg) {
        double dx = x - estX, dy = y - estY;
        double h = Math.toRadians(headingDeg);
        driveInches(dx * Math.cos(h) + dy * Math.sin(h), -dx * Math.sin(h) + dy * Math.cos(h), headingDeg);
        estX = x;
        estY = y;
    }

    /** Strafes left (toward our alliance wall when facing up-field) until the wheels stop turning. */
    private void strafeToWall() {
        ElapsedTime t = new ElapsedTime();
        ElapsedTime still = new ElapsedTime();
        ElapsedTime sample = new ElapsedTime();
        int last = rightFrontDrive.getCurrentPosition();
        while (opModeIsActive() && t.seconds() < 3) {
            double turn = Math.max(-0.3, Math.min(0.3, wrap(90 - fieldHeading()) * 0.03));
            double l = 0.35;
            setDrivePower(-l - turn, l + turn, l - turn, -l + turn);
            int now = rightFrontDrive.getCurrentPosition();
            // against a wall the wheels still slip a little: stopped is under STALL_TPS, not zero
            if (Math.abs(now - last) / Math.max(sample.seconds(), 1e-3) > STALL_TPS) still.reset();
            sample.reset();
            last = now;
            if (t.seconds() > 0.4 && still.seconds() > 0.25) break;
            sleep(20);
        }
        stopDrive();
        sleep(100);
    }

    /** Backs up (holding the start heading) until the robot stops against the wall. */
    private void backToWall() {
        wallBump(-0.3);
    }

    /** Drives straight (power f: + forward, - back) holding the start heading until the robot stops against a wall. */
    private void wallBump(double f) {
        ElapsedTime t = new ElapsedTime();
        ElapsedTime still = new ElapsedTime();
        ElapsedTime sample = new ElapsedTime();
        int last = rightFrontDrive.getCurrentPosition();
        while (opModeIsActive() && t.seconds() < 2.5) {
            double turn = Math.max(-0.3, Math.min(0.3, wrap(START_HEADING_DEG - fieldHeading()) * 0.03));
            setDrivePower(f - turn, f + turn, f - turn, f + turn);
            int now = rightFrontDrive.getCurrentPosition();
            // against a wall the wheels still slip a little: stopped is under STALL_TPS, not zero
            if (Math.abs(now - last) / Math.max(sample.seconds(), 1e-3) > STALL_TPS) still.reset();
            sample.reset();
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
            serviceIntake();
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