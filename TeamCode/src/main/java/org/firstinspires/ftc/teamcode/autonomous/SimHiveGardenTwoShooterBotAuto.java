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
    // Flower servos (mounted on opposite sides, mechanically linked), held up as in the team's autos
    private Servo flower1 = null;
    private Servo flower2 = null;
    private IMU imu = null;
    private DcMotor leftIntake = null;
    private DcMotor rightIntake = null;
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
    // Fired as the team's autos do (AutonomousPosition1HiveUp): open the gate once the flywheel is at
    // 90 % of its speed and leave it open, so the balls go through back to back.
    public final int POLLEN_TARGET_VELOCITY = 1200;  // the team's autos (upstream 0e5a9cb)
    public final double POLLEN_MIN_GATE_VELOCITY = POLLEN_TARGET_VELOCITY * 0.90;
    public final double POLLEN_SPINUP_MAX_S = 2.0;   // open the gate anyway after this long
    // One ball at a time. The gate opens and stays open until the flywheel speed dips by
    // POLLEN_DIP_TPS (a ball went through: it takes energy from the wheel), or POLLEN_OPEN_MAX_S
    // passes (no ball came); then it closes and opens again only once the flywheel is back to
    // POLLEN_RECOVER_VELOCITY, at least POLLEN_SHOT_GAP_S after the last opening.
    // On the robot, with the gate left open the balls went through back to back and many fell short;
    // with a fixed 0.2 s opening only 2 of 4 went (the gate servo needs time to open).
    public final int POLLEN_SHOTS = 4;               // shots per volley (it holds at most 4)
    public final int POLLEN_OPENINGS_MAX = 6;        // gate openings per volley, counting ones with no ball
    // Stop after this many openings in a row with no dip (empty), but only once the gate has opened
    // POLLEN_SHOTS times: on the robot a ball can go without a dip big enough to see, and stopping
    // on two of those left the 4th preload in the robot (3 of 4 fired).
    public final int POLLEN_EMPTY_STOP = 2;
    public final double POLLEN_DIP_TPS = 45;         // (estimate) drop that means a ball went: in the simulator a ball drops it 61-66, an empty opening 26
    public final double POLLEN_OPEN_MAX_S = 0.6;     // (estimate) gate open at most this long per ball
    public final double POLLEN_SHOT_GAP_S = 0.6;     // (estimate) at least this long between openings
    // The team's gate threshold (90 %), now checked before every ball: their 1200 ticks/s is tuned
    // for balls leaving at about that speed. In the simulator waiting for 97 % tipped the HIVE less
    // often (6 of 12 runs, 10 of 12 at 90 %): the faster balls fly long.
    public final double POLLEN_RECOVER_VELOCITY = POLLEN_MIN_GATE_VELOCITY;
    public final double POLLEN_RECOVER_MAX_S = 1.0;  // open the gate anyway after this long

    // Movement Speeds
    public final double DRIVE_SPEED = 0.8;
    public final double STRAFE_SPEED = 0.8; // Speed used for strafing left

    // Drive Balance Trims (Matches TeleOp to prevent drifting while driving straight)
    public final double LEFT_DRIVE_MULTIPLIER = 1.0;
    public final double RIGHT_DRIVE_MULTIPLIER = 1.0;

    // Movement Durations (Seconds)
    public final double MOVE_BACK_DURATION = 0.4;
    public final double STRAFE_LEFT_DURATION = 1.2;   // Adjust this duration to control how far it strafes left

    // Route (inches, degrees) in red's field frame; the blue start is the same route seen from the
    // other side of the field. Our CELL's opening faces the audience, so shots go in far more often
    // from near the audience wall.
    // Start (team): behind our HIVE, flush against the audience wall, shooters aimed at the raised CELL.
    // two-shooter-bot is an 18 in cube: flush against the wall its centre is 9 in out. Positive drive
    // power moves it toward its INTAKE; the shooters fire out of the back. So at the start the robot
    // FACES the audience wall (heading -90) with the HIVE behind it, as in the team's Pedro autos.
    // It never turns: the GARDEN pass strafes along the wall with the intake over the balls, and
    // the robot's left is toward the centre line (+x), its right toward our alliance wall (-x).
    public final double START_X = -12.75, START_Y = -63.0, START_HEADING_DEG = -90.0;
    public final double GARDEN_Y = -59.5;             // robot centre: the back intake reaches the balls against the wall
    public final double GARDEN_DWELL_S = 1.0;         // intake on at the GARDEN end, for the last ball
    public final double GARDEN_START_X = -46.0, GARDEN_END_X = -63.0;
    public final double GARDEN_POWER = 0.3;
    public final double RETURN_X = -18.0;             // second volley: odometry drifts after the GARDEN, keep clear of the centre line
    public final double TURN_X = -22.0;               // turn here: at the start x the corners would cross the centre line
    public final double LANE_X = -52.0;               // clear of the red-wall FLOWER
    // The LOADING ZONE runs y 25-48 along our alliance wall: park in its audience half (robot y 17-35)
    // so our alliance partner can park in the far half (y 36.5-48) too.
    // The robot drives straight up the lane from the audience wall to the park spot: no trip to the
    // far wall first, which our partner may be blocking. Dead reckoning from the audience wall drifts a
    // few inches over the 85 in, so PARK_Y aims at the middle of the window (robot y 16-27.5).
    public final double PARK_Y = 19.0;                // lands y 21-25 in the simulator (it overshoots 2-6 in)
    public final double PARK_POWER = 0.8;             // the park leg is long
    public final double STALL_TPS = 250;              // wheel ticks/s under which a wall bump has stopped (~30 % of free speed)
    public final double WALL_GAP_IN = 3.0;            // how far to back off the wall after finding it
    public final double ROUTE_POWER = 0.7;
    public final double TICKS_PER_INCH = 537.7 / (2 * Math.PI * 2.047);   // goBILDA 312 rpm, 104 mm wheels
    // Parking is worth 5 (PARK) + 3 (LEAVE): the second volley stops firing at this match time so the
    // park leg (in the simulator at most 4.9 s from the last shot, straight up the lane to the LOADING
    // ZONE; 7 s leaves margin on the robot) always finishes before AUTO ends at 30 s. A normal run
    // fires its last shot by about 17 s.
    public final double PARK_LEG_S = 7.0;
    public final double LAST_SHOT_BY_S = 30.0 - PARK_LEG_S - 0.5;
    // ==========================================

    // Pollen & Nectar Gate Positions
    // Intake power that pulls balls in. On the robot +1.0 spun the rollers backward (pushing the
    // GARDEN balls away), with the directions set as in TeleOp (left FORWARD, right REVERSE).
    public final double INTAKE_IN_POWER = -1.0;

    public final double POLLEN_GATE_CLOSED = 0.0;
    public final double POLLEN_GATE_OPEN = 0.3;
    public final double NECTAR_GATE_CLOSED = 0.0;
    public final double FLOWER_UP = 0.0;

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
        flower1 = hardwareMap.get(Servo.class, "flower1");
        flower2 = hardwareMap.get(Servo.class, "flower2");
        flower1.setDirection(Servo.Direction.REVERSE);
        flower2.setDirection(Servo.Direction.FORWARD);
        imu = hardwareMap.get(IMU.class, "imu");
        leftIntake = hardwareMap.get(DcMotor.class, "left_intake");
        rightIntake = hardwareMap.get(DcMotor.class, "right_intake");
        leftIntake.setDirection(DcMotor.Direction.FORWARD);
        rightIntake.setDirection(DcMotor.Direction.REVERSE);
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
        flower1.setPosition(FLOWER_UP);
        flower2.setPosition(FLOWER_UP);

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
            // STEP 1: Fire the POLLEN preload (gate open once the flywheel is at speed)
            // ==========================================
            estX = START_X;
            estY = START_Y;
            // 1. shoot the preload from the start, where the team's velocity is tuned
            pollenLauncher.setVelocity(POLLEN_TARGET_VELOCITY);
            fireVolley();
            pollenLauncher.setVelocity(0);

            // 2. collect the GARDEN along the audience wall: the intake (front) faces the wall
            driveTo(START_X, GARDEN_Y, START_HEADING_DEG);
            driveTo(GARDEN_START_X, GARDEN_Y, START_HEADING_DEG);
            intakeOn = true;
            double saved = ROUTE_POWER_NOW;
            ROUTE_POWER_NOW = GARDEN_POWER;
            driveTo(GARDEN_END_X, GARDEN_Y, START_HEADING_DEG);
            ROUTE_POWER_NOW = saved;
            ElapsedTime dwell = new ElapsedTime();
            while (opModeIsActive() && dwell.seconds() < GARDEN_DWELL_S) {
                serviceIntake();
                sleep(20);
            }
            intakeOn = false;
            leftIntake.setPower(0);
            rightIntake.setPower(0);

            // 3. back to the start spot (driving into the wall re-registers it) and shoot again
            pollenLauncher.setVelocity(POLLEN_TARGET_VELOCITY);
            driveTo(RETURN_X, GARDEN_Y, START_HEADING_DEG);
            forwardToWall();
            estX = RETURN_X;
            estY = START_Y;
            turnTo(START_HEADING_DEG);
            volleyDeadlineS = LAST_SHOT_BY_S;   // always leave time to park
            fireVolley();
            pollenLauncher.setVelocity(0);

            // 4. park in the audience half of the LOADING ZONE, off the wall (always: PARK 5 + LEAVE 3)
            ROUTE_POWER_NOW = PARK_POWER;
            driveTo(RETURN_X, GARDEN_Y, START_HEADING_DEG);
            driveTo(LANE_X, GARDEN_Y, START_HEADING_DEG);
            driveTo(LANE_X, PARK_Y, START_HEADING_DEG);
            strafeToWall();
            driveInches(0, WALL_GAP_IN, START_HEADING_DEG);   // left: away from our alliance wall
            stopDrive();

            telemetry.addData("Autonomous Step", "Complete");
            telemetry.update();
        }
    }

    // ==========================================
    // HELPER METHODS
    // ==========================================

    /**
     * While collecting: runs the intake. Nothing counts the balls (the robot has no ball-count
     * sensors yet) and each slope holds about 6, so G407 (at most 4 CONTROLLED) rests on the route:
     * the volley before keeps the gate open until the preload is gone, and the GARDEN holds only 4 POLLEN. Taking
     * more than 4 by accident is a warning; 6+ (or repeated 5s) is a MAJOR FOUL, 20 points to the
     * opponent. Do not run the intake where other balls lie.
     */
    private void serviceIntake() {
        if (!intakeOn) return;
        leftIntake.setPower(INTAKE_IN_POWER);
        rightIntake.setPower(INTAKE_IN_POWER);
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
     * Fires the stored POLLEN one ball at a time: waits for the flywheel to be at speed, opens the
     * gate until the flywheel speed dips (a ball went through) or POLLEN_OPEN_MAX_S, closes it and
     * waits for the flywheel to recover before the next ball. Stops after POLLEN_SHOTS dips or
     * POLLEN_OPENINGS_MAX openings or POLLEN_EMPTY_STOP empty ones in a row, and early at
     * volleyDeadlineS (time to park).
     */
    private void fireVolley() {
        int shots = 0, empty = 0;
        StringBuilder drops = new StringBuilder();   // flywheel drop (ticks/s) at each opening, for tuning POLLEN_DIP_TPS
        for (int opening = 0; opening < POLLEN_OPENINGS_MAX && shots < POLLEN_SHOTS
                && !(opening >= POLLEN_SHOTS && empty >= POLLEN_EMPTY_STOP)
                && opModeIsActive() && matchTime.seconds() < volleyDeadlineS; opening++) {
            // wait for speed: the first ball from rest needs the spin-up, the others the recovery
            double need = POLLEN_RECOVER_VELOCITY;
            double maxWait = opening == 0 ? POLLEN_SPINUP_MAX_S : POLLEN_RECOVER_MAX_S;
            ElapsedTime wait = new ElapsedTime();
            while (opModeIsActive() && matchTime.seconds() < volleyDeadlineS && wait.seconds() < maxWait
                    && (pollenLauncher.getVelocity() < need || (opening > 0 && wait.seconds() < POLLEN_SHOT_GAP_S))) {
                telemetry.addData("Autonomous Step", opening == 0 ? "Spinning up" : "Recovering speed");
                telemetry.addData("Shots", shots);
                telemetry.addData("Velocity", pollenLauncher.getVelocity());
                telemetry.addData("Drops", drops.toString());
                telemetry.update();
            }
            if (!opModeIsActive() || matchTime.seconds() >= volleyDeadlineS) break;
            double peak = pollenLauncher.getVelocity();
            pollenGate.setPosition(POLLEN_GATE_OPEN);
            ElapsedTime open = new ElapsedTime();
            boolean dipped = false;
            double low = peak;
            while (opModeIsActive() && open.seconds() < POLLEN_OPEN_MAX_S) {
                double v = pollenLauncher.getVelocity();
                peak = Math.max(peak, v);
                low = Math.min(low, v);
                if (v < peak - POLLEN_DIP_TPS) { dipped = true; break; }   // below the highest speed since opening
                telemetry.addData("Autonomous Step", "Firing Pollen");
                telemetry.addData("Shots", shots);
                telemetry.addData("Velocity", pollenLauncher.getVelocity());
                telemetry.addData("Drops", drops.toString());
                telemetry.update();
            }
            pollenGate.setPosition(POLLEN_GATE_CLOSED);
            if (dipped) { shots++; empty = 0; } else empty++;
            drops.append(String.format("%.0f%s ", peak - low, dipped ? "" : "?"));   // "?": no shot seen
        }
        pollenGate.setPosition(POLLEN_GATE_CLOSED);
        sleep(250); // let the gate close before moving
    }

    /** Drives to a field position (red frame) holding a field heading, from the current estimate. */
    private void driveTo(double x, double y, double headingDeg) {
        double dx = x - estX, dy = y - estY;
        double h = Math.toRadians(headingDeg);
        driveInches(dx * Math.cos(h) + dy * Math.sin(h), -dx * Math.sin(h) + dy * Math.cos(h), headingDeg);
        estX = x;
        estY = y;
    }

    /** Strafes right (toward our alliance wall: the robot faces the audience wall) until the wheels stop turning. */
    private void strafeToWall() {
        ElapsedTime t = new ElapsedTime();
        ElapsedTime still = new ElapsedTime();
        ElapsedTime sample = new ElapsedTime();
        int last = rightFrontDrive.getCurrentPosition();
        while (opModeIsActive() && t.seconds() < 3) {
            double turn = Math.max(-0.3, Math.min(0.3, wrap(START_HEADING_DEG - fieldHeading()) * 0.03));
            double l = -0.35;   // negative: to the robot's right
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

    /** Drives forward (holding the start heading) until the robot stops against the audience wall it faces. */
    private void forwardToWall() {
        wallBump(0.3);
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