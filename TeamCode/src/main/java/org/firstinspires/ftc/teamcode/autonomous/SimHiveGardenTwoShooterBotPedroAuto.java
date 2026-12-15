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

import static com.pedropathing.api.Paths.line;
import static com.qualcomm.robotcore.hardware.DcMotor.ZeroPowerBehavior.BRAKE;

import com.pedropathing.algorithm.Foresight;
import com.pedropathing.algorithm.ForesightConfig;
import com.pedropathing.follower.Follower;
import com.pedropathing.math.Pose;
import com.pedropathing.paths.Path;
import com.pedropathing.revhub.drivetrains.Mecanum;
import com.pedropathing.revhub.localizers.PinpointLocalizer;
import com.qualcomm.robotcore.eventloop.opmode.Autonomous;
import com.qualcomm.robotcore.eventloop.opmode.LinearOpMode;
import com.qualcomm.robotcore.hardware.DcMotor;
import com.qualcomm.robotcore.hardware.DcMotorEx;
import com.qualcomm.robotcore.hardware.PIDFCoefficients;
import com.qualcomm.robotcore.hardware.Servo;
import com.qualcomm.robotcore.util.ElapsedTime;
import org.firstinspires.ftc.teamcode.mechanisms.BallCounter;
import org.firstinspires.ftc.teamcode.pedro.Constants;

/**
 * SimHiveGardenTwoShooterBotAuto with Pedro Pathing: the same plan (preload volley from the start, the
 * GARDEN along the audience wall, a second volley from the start, park in the audience half of the LOADING ZONE), but
 * every move is a Pedro path on the Pinpoint instead of encoder dead-reckoning and wall bumps.
 * Constants (pedro/Constants.java) are tuned in the simulator, not yet on the robot.
 */
@Autonomous(name = "Sim: Hive Garden (two-shooter-bot, Pedro)", group = "ERROR404")
public class SimHiveGardenTwoShooterBotPedroAuto extends LinearOpMode {

    private DcMotorEx pollenLauncher = null;
    private Servo nectarGate = null;
    private Servo pollenGate = null;
    private DcMotor leftIntake = null;
    private DcMotor rightIntake = null;
    // two-shooter-bot: counts the balls on the sorter's slopes, so the intake stops at 4 (G407)
    private final BallCounter balls = new BallCounter();
    private boolean intakeOn = false;

    private Follower follower;
    private ForesightConfig foresight;
    // match clock (from START) and the time after which fireVolley stops, to leave time to park
    private final ElapsedTime matchTime = new ElapsedTime();
    private double volleyDeadlineS = Double.MAX_VALUE;

    // ==========================================
    // TUNING VARIABLES
    // ==========================================
    // Launcher Settings (as SimHiveGardenTwoShooterBotAuto)
    public final int POLLEN_TARGET_VELOCITY = 1125;
    public final double VELOCITY_TOLERANCE = 0.05;
    public final double SETTLED_CHANGE = 0.005;
    public final double RECOVER_SECONDS = 0.15;
    public final int POLLEN_SHOTS = 4;

    // Route (inches, degrees) in red's field frame (+x toward the blue wall, +y away from the
    // audience); the blue start is the same route seen from the other side of the field.
    // Start: behind our HIVE, flush against the audience wall, shooters facing the raised CELL.
    // two-shooter-bot never turns: the GARDEN pass strafes along the wall with the back intake over the balls.
    public final double START_X = -12.75, START_Y = -63.0, START_HEADING_DEG = 90.0;
    public final double GARDEN_Y = -59.5;             // robot centre: the back intake reaches the balls against the wall
    public final double GARDEN_DWELL_S = 1.0;         // intake on at the GARDEN end, for the last ball
    public final double GARDEN_START_X = -46.0, GARDEN_END_X = -63.0;
    public final double GARDEN_SPEED = 0.3;           // fraction of top speed along the balls
    public final double LANE_X = -52.0;               // clear of the red-wall FLOWER
    public final double WALL_X = -63.0;               // robot centre flush against our alliance wall (18 in robot)
    // The LOADING ZONE runs y 25-48 along our alliance wall: park in its audience half (robot y 17-35)
    // so our alliance partner can park in the far half (y 36.5-48) too.
    // Odometry drifts up to ~5 in over the 85 in from the audience wall, so the robot first touches the
    // far wall (resets y) and parks from there: 37 in back, within ~1.5 in.
    public final double PARK_X = -60.0, PARK_Y = 25.5; // partly in the LOADING ZONE, 3 in off the wall
    public final double FAR_APPROACH_Y = 56.0;        // drive here, then creep into the far wall
    public final double FAR_WALL_Y = 63.0;            // robot centre flush against the far wall (18 in robot)
    public final double PATH_TIMEOUT_S = 4.0;
    // Parking is worth 5 (PARK) + 3 (LEAVE): the second volley stops firing at this match time so the
    // park leg (in the simulator at most 10.4 s from the last shot, via the far wall, to the LOADING
    // ZONE) always finishes before AUTO ends at 30 s. A normal run fires its last shot by about 17 s.
    public final double PARK_LEG_S = 11.0;
    public final double LAST_SHOT_BY_S = 30.0 - PARK_LEG_S - 0.5;
    // ==========================================

    public final double POLLEN_GATE_CLOSED = 0.0;
    public final double POLLEN_GATE_OPEN = 0.3;
    public final double NECTAR_GATE_CLOSED = 0.0;

    private final double H = Math.toRadians(START_HEADING_DEG);

    @Override
    public void runOpMode() {
        nectarGate = hardwareMap.get(Servo.class, "nectar_gate");
        nectarGate.setDirection(Servo.Direction.REVERSE);
        pollenLauncher = hardwareMap.get(DcMotorEx.class, "pollen_launcher");
        pollenGate = hardwareMap.get(Servo.class, "pollen_gate");
        leftIntake = hardwareMap.get(DcMotor.class, "left_intake");
        rightIntake = hardwareMap.get(DcMotor.class, "right_intake");
        leftIntake.setDirection(DcMotor.Direction.FORWARD);
        rightIntake.setDirection(DcMotor.Direction.REVERSE);
        balls.build(hardwareMap);

        pollenLauncher.setDirection(DcMotor.Direction.FORWARD);
        pollenLauncher.setZeroPowerBehavior(BRAKE);
        pollenLauncher.setMode(DcMotor.RunMode.RUN_USING_ENCODER);
        pollenLauncher.setPIDFCoefficients(DcMotor.RunMode.RUN_USING_ENCODER, new PIDFCoefficients(40, 0, 0, 12.5));

        nectarGate.setPosition(NECTAR_GATE_CLOSED);
        pollenGate.setPosition(POLLEN_GATE_CLOSED);

        // Pedro: the drivetrain, Pinpoint and Foresight constants of two-shooter-bot; this OpMode keeps
        // the Foresight config so it can slow down the GARDEN pass.
        foresight = Constants.followerConfig();
        follower = new Follower(
                new PinpointLocalizer(hardwareMap, Constants.localizerConfig()),
                new Mecanum(hardwareMap, Constants.drivetrainConfig()),
                new Foresight(foresight));
        Pose start = new Pose(START_X, START_Y, H);
        follower.setPose(start);

        telemetry.addData("Status", "Initialized. Waiting for Start.");
        telemetry.update();

        waitForStart();
        matchTime.reset();
        if (!opModeIsActive()) return;
        follower.setPose(start);   // the Pinpoint resets its IMU during INIT
        follower.hold(start);

        // 1. shoot the preload from the start, where the team's velocity is tuned
        pollenLauncher.setVelocity(POLLEN_TARGET_VELOCITY);
        fireVolley();
        pollenLauncher.setVelocity(0);

        // 2. collect the GARDEN along the audience wall: the intake faces the wall
        go(START_X, GARDEN_Y);
        go(GARDEN_START_X, GARDEN_Y);
        intakeOn = true;
        go(line(follower.pose(), new Pose(GARDEN_END_X, GARDEN_Y, H)).constant(H)
                .with(foresight.maxPathSpeed.at(GARDEN_SPEED)));
        waitSeconds(GARDEN_DWELL_S);
        intakeOn = false;
        leftIntake.setPower(0);
        rightIntake.setPower(0);

        // 3. back to the start spot, square up on the audience wall (it resets the drift and any
        // start heading error), and shoot again from the start, where the velocity is tuned
        pollenLauncher.setVelocity(POLLEN_TARGET_VELOCITY);
        go(START_X, GARDEN_Y);
        backToWall();
        follower.hold(follower.pose());
        volleyDeadlineS = LAST_SHOT_BY_S;   // always leave time to park
        fireVolley();
        waitSeconds(0.25); // let the gate close before moving
        pollenLauncher.setVelocity(0);
        pollenGate.setPosition(POLLEN_GATE_CLOSED);

        // 4. park in the audience half of the LOADING ZONE, off the wall (always: PARK 5 + LEAVE 3)
        go(START_X, GARDEN_Y);
        go(LANE_X, GARDEN_Y);
        go(LANE_X, FAR_APPROACH_Y);
        forwardToWall();
        go(LANE_X, PARK_Y);
        strafeToWall();
        go(PARK_X, PARK_Y);
        waitSeconds(0.3);

        telemetry.addData("Autonomous Step", "Complete");
        telemetry.update();
    }

    // ==========================================
    // HELPER METHODS
    // ==========================================

    /** Drives a straight line from where the robot is to a field position, holding the start heading. */
    private void go(double x, double y) {
        go(line(follower.pose(), new Pose(x, y, H)).constant(H));
    }

    /** Follows a path to its end (servicing the intake), then holds its end pose. */
    private void go(Path path) {
        follower.follow(path);
        ElapsedTime t = new ElapsedTime();
        while (opModeIsActive() && follower.isBusy() && t.seconds() < PATH_TIMEOUT_S) {
            follower.update();
            serviceIntake();
            telemetry.addData("Pose", "%.1f %.1f %.0f", follower.pose().x(), follower.pose().y(), Math.toDegrees(follower.pose().heading()));
            telemetry.update();
        }
        follower.hold(path.endPose());
    }

    /** Backs into the audience wall and resets y there (see bumpWall). */
    private void backToWall() {
        bumpWall(-0.3, 0);
        Pose p = follower.pose();
        follower.setPose(new Pose(p.x(), START_Y, p.heading()));
    }

    /** Drives forward into the far wall and resets y there (see bumpWall). */
    private void forwardToWall() {
        bumpWall(0.35, 0);
        Pose p = follower.pose();
        follower.setPose(new Pose(p.x(), FAR_WALL_Y, p.heading()));
    }

    /** Strafes left into our alliance wall and resets x there (see bumpWall). */
    private void strafeToWall() {
        bumpWall(0, 0.35);
        Pose p = follower.pose();
        follower.setPose(new Pose(WALL_X, p.y(), p.heading()));
    }

    /**
     * Drives (robot-relative powers) into a wall until the robot stops, holding the start heading
     * on the Pinpoint so a corner touching first does not twist it. Its centre is then half a
     * robot from the wall: the caller resets that coordinate, which clears the drift built up
     * along the route (a start heading off by 3 deg is 5 in sideways after 100 in).
     */
    private void bumpWall(double forward, double left) {
        ElapsedTime t = new ElapsedTime();
        ElapsedTime still = new ElapsedTime();
        Pose last = follower.pose();
        while (opModeIsActive() && t.seconds() < 2.0) {
            double err = Math.atan2(Math.sin(H - follower.pose().heading()), Math.cos(H - follower.pose().heading()));
            follower.manual(forward, left, Math.max(-0.3, Math.min(0.3, err * 1.5)));
            follower.update();
            Pose now = follower.pose();
            if (Math.hypot(now.x() - last.x(), now.y() - last.y()) > 0.05) still.reset();
            last = now;
            if (t.seconds() > 0.4 && still.seconds() > 0.25) break;
        }
        follower.manual(0, 0, 0);
        follower.update();
    }

    /** Waits while holding the current pose and servicing the intake. */
    private void waitSeconds(double s) {
        ElapsedTime t = new ElapsedTime();
        while (opModeIsActive() && t.seconds() < s) {
            follower.update();
            serviceIntake();
        }
    }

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
            ElapsedTime drop = new ElapsedTime();
            while (opModeIsActive() && drop.seconds() < 0.4) follower.update();
            pollenGate.setPosition(POLLEN_GATE_CLOSED);
        }
        telemetry.addData("Balls", "POLLEN %d, NECTAR %d", balls.pollen(), balls.nectar());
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
                    follower.update();   // keep holding the shooting pose
                }
                pollenGate.setPosition(POLLEN_GATE_CLOSED);
                if (pollenLauncher.getVelocity() > before * 0.96) break;   // nothing went through: empty
                fired++;
                steady.reset();
            }
            follower.update();
            telemetry.addData("Autonomous Step", "Firing Pollen %d/%d", fired + 1, POLLEN_SHOTS);
            telemetry.addData("Velocity", v);
            telemetry.update();
        }
        waitSeconds(0.25); // let the gate close
    }

}
