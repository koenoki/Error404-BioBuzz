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

import com.pedropathing.follower.Follower;
import com.pedropathing.math.Pose;
import com.pedropathing.paths.Path;
import com.qualcomm.robotcore.eventloop.opmode.Autonomous;
import com.qualcomm.robotcore.eventloop.opmode.LinearOpMode;
import com.qualcomm.robotcore.hardware.DcMotor;
import com.qualcomm.robotcore.hardware.DcMotorEx;
import com.qualcomm.robotcore.hardware.PIDFCoefficients;
import com.qualcomm.robotcore.hardware.Servo;
import com.qualcomm.robotcore.util.ElapsedTime;
import org.firstinspires.ftc.teamcode.pedro.Constants;

/**
 * SimHiveGardenTwoShooterBotAuto with Pedro Pathing: the same plan (preload volley from the start, the
 * GARDEN along the audience wall, a second volley from the start, park in the audience half of the LOADING ZONE), but
 * every move is a Pedro path on the Pinpoint instead of encoder dead-reckoning and wall bumps.
 * Constants (pedro/Constants.java): drivetrain and Pinpoint from the team's AutoTune on the robot,
 * Foresight still tuned in the simulator only.
 */
@Autonomous(name = "Sim: Hive Garden (two-shooter-bot 2, Pedro)", group = "ERROR404")
public class SimHiveGardenTwoShooterBotPedroAuto extends LinearOpMode {

    private DcMotorEx pollenLauncher = null;
    private Servo nectarGate = null; 
    private Servo pollenGate = null;
    private Servo flower1 = null;
    private Servo flower2 = null;
    private DcMotor leftIntake = null;
    private DcMotor rightIntake = null;
    private boolean intakeOn = false;

    private Follower follower;
    // match clock (from START) and the time after which fireVolley stops, to leave time to park
    private final ElapsedTime matchTime = new ElapsedTime();
    private double volleyDeadlineS = Double.MAX_VALUE;
    // what each volley did (shots seen, openings, match time, why it stopped), kept on the Driver
    // Station to the end of AUTO, for tuning on the robot
    private final StringBuilder volleyReport = new StringBuilder();

    // ==========================================
    // TUNING VARIABLES
    // ==========================================
    // Launcher Settings (as SimHiveGardenTwoShooterBotAuto and the team's autos): the gate opens once
    // the flywheel is at 90 % of its speed and stays open, so the balls go through back to back.
    public final int POLLEN_TARGET_VELOCITY = 1200;
    public final double POLLEN_MIN_GATE_VELOCITY = POLLEN_TARGET_VELOCITY * 0.90;
    public final double POLLEN_SPINUP_MAX_S = 2.0;   // open the gate anyway after this long
    // The first shot of a volley waits until the flywheel has been spinning at least this long, not
    // only until it reads 90 %: on the robot the first preload shot, fired as soon as the flywheel
    // got to 90 % from rest, fell short of the HIVE (the wheel is still accelerating and has no
    // stored speed to spare). The second volley spins up on the drive back, so it does not wait.
    public final double POLLEN_FIRST_SHOT_SPIN_S = 2.0;   // (estimate)
    private final ElapsedTime spinTime = new ElapsedTime();   // since the flywheel was last started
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

    // Route (inches, degrees) in red's field frame (+x toward the blue wall, +y away from the
    // audience); the blue start is the same route seen from the other side of the field.
    // Start: behind our HIVE, flush against the audience wall, shooters facing the raised CELL.
    // Positive drive power moves two-shooter-bot toward its INTAKE and the shooters fire out of the
    // back, so it starts FACING the audience wall (heading -90), as in the team's Pedro autos.
    // It never turns: the GARDEN pass strafes along the wall with the intake over the balls.
    public final double START_X = -12.75, START_Y = -63.0, START_HEADING_DEG = -90.0;
    // The 4 GARDEN balls (2.8 in) lie against the audience wall from the corner, x -72 to -60.8,
    // y -72 to -69.2. On the robot a pass along them (front edge 0.7 in short) took none, and a pass
    // closer pushes them along the wall. So the robot lines up in front of the row at GARDEN_X, clear
    // of the balls, and drives straight at the wall with the intake on: its 15 in intake spans the
    // whole row there. It presses against the balls and the wall for GARDEN_PUSH_S in all: 1.5 s took
    // none on the robot, so it now gives the rollers about 2.5 s on the balls.
    public final double GARDEN_X = -63.0;             // robot centre: flush against our alliance wall
    public final double GARDEN_APPROACH_Y = -57.0;    // robot centre: front edge 3.8 in from the balls
    public final double GARDEN_Y = -59.5;             // leaving the start spot and the park route along the wall
    public final double GARDEN_PUSH_POWER = 0.25;     // drive power toward the wall, into the balls
    public final double GARDEN_PUSH_S = 3.0;          // (estimate) about 0.6 s to reach the balls, the rest pressing
    public final double LANE_X = -52.0;               // clear of the red-wall FLOWER
    public final double WALL_X = -63.0;               // robot centre flush against our alliance wall (18 in robot)
    // The LOADING ZONE runs y 25-48 along our alliance wall: park in its audience half (robot y 17-35)
    // so our alliance partner can park in the far half (y 36.5-48) too.
    // The robot drives straight up the lane from the audience wall to the park spot: no trip to the
    // far wall first, which our partner may be blocking. Odometry drifts up to ~5 in over the 85 in
    // from the audience wall, so PARK_Y aims at the middle of the window (robot y 16-27.5).
    public final double PARK_X = -60.0, PARK_Y = 20.5; // 3 in off the wall; lands y 20.5-24 in the simulator
    public final double PATH_TIMEOUT_S = 4.0;
    // When the robot has stopped is judged from how far the Pinpoint position moved over the last
    // fraction of a second, not from its speed: on the robot the speed reading stayed above the
    // thresholds while the wheels pushed against the wall at the park spot (pressed there, the
    // heading correction rocks the robot, and that reads as speed), so the moves ran to their time
    // limits with the wheels spinning.
    // A path is done once the robot is within GO_DONE_IN of its end and has stopped there ...
    public final double GO_DONE_IN = 1.0;
    // ... or once it has moved under GO_STUCK_IN in the last GO_STUCK_S (blocked: the wall, a ball on
    // the floor from a missed shot, or a target past the wall when the position is a little off).
    public final double GO_STUCK_IN = 0.3;
    public final double GO_STUCK_S = 0.75;
    // Wall bumps: drive by path to WALL_APPROACH_IN from the wall, then bump the rest at BUMP_POWER,
    // until the robot moved under BUMP_STILL_IN toward the wall in the last BUMP_STILL_S.
    public final double WALL_APPROACH_IN = 2.0;
    public final double BUMP_STILL_IN = 0.15;
    public final double BUMP_STILL_S = 0.3;
    public final double BUMP_POWER = 0.4;
    public final double BUMP_TIMEOUT_S = 1.5;         // the bump covers about 2 in
    // Parking is worth 5 (PARK) + 3 (LEAVE): the second volley stops firing at this match time so the
    // park leg (in the simulator at most 4.6 s from the last shot, straight up the lane to the LOADING
    // ZONE; 7 s leaves margin on the robot) always finishes before AUTO ends at 30 s. A normal run
    // fires its last shot by about 17 s.
    public final double PARK_LEG_S = 7.0;
    public final double LAST_SHOT_BY_S = 30.0 - PARK_LEG_S - 0.5;
    // ==========================================

    // Intake power that pulls balls in. On the robot +1.0 spun the rollers backward (pushing the
    // GARDEN balls away), with the directions set as in TeleOp (left FORWARD, right REVERSE).
    public final double INTAKE_IN_POWER = -1.0;

    public final double POLLEN_GATE_CLOSED = 0.0;
    public final double POLLEN_GATE_OPEN = 0.3;
    public final double NECTAR_GATE_CLOSED = 0.0;
    public final double FLOWER_UP = 0.0;

    private final double H = Math.toRadians(START_HEADING_DEG);

    @Override
    public void runOpMode() {
        nectarGate = hardwareMap.get(Servo.class, "nectar_gate");
        nectarGate.setDirection(Servo.Direction.REVERSE);
        pollenLauncher = hardwareMap.get(DcMotorEx.class, "pollen_launcher");
        pollenGate = hardwareMap.get(Servo.class, "pollen_gate");
        leftIntake = hardwareMap.get(DcMotor.class, "left_intake");
        rightIntake = hardwareMap.get(DcMotor.class, "right_intake");
        flower1 = hardwareMap.get(Servo.class, "flower1");
        flower2 = hardwareMap.get(Servo.class, "flower2");
        flower1.setDirection(Servo.Direction.REVERSE);
        flower2.setDirection(Servo.Direction.FORWARD);
        leftIntake.setDirection(DcMotor.Direction.FORWARD);
        rightIntake.setDirection(DcMotor.Direction.REVERSE);

        pollenLauncher.setDirection(DcMotor.Direction.FORWARD);
        pollenLauncher.setZeroPowerBehavior(BRAKE);
        pollenLauncher.setMode(DcMotor.RunMode.RUN_USING_ENCODER);
        pollenLauncher.setPIDFCoefficients(DcMotor.RunMode.RUN_USING_ENCODER, new PIDFCoefficients(40, 0, 0, 12.5));

        nectarGate.setPosition(NECTAR_GATE_CLOSED);
        pollenGate.setPosition(POLLEN_GATE_CLOSED);
        flower1.setPosition(FLOWER_UP);
        flower2.setPosition(FLOWER_UP);

        // Pedro: the drivetrain, Pinpoint and Foresight constants of two-shooter-bot
        follower = Constants.create(hardwareMap);
        Pose start = new Pose(START_X, START_Y, H);
        follower.setPose(start);

        telemetry.addData("Status", "Initialized. Waiting for Start.");
        telemetry.update();

        waitForStart();
        matchTime.reset();
        if (!opModeIsActive()) return;
        follower.setPose(start);   // the Pinpoint resets its IMU during INIT
        follower.hold(start);

        // 1. shoot the preload from the start, where the team's velocity is tuned. The intake rollers
        // carry the balls up to the gate, so they run during every volley (nothing lies near the start).
        pollenLauncher.setVelocity(POLLEN_TARGET_VELOCITY);
        spinTime.reset();
        intakeOn = true;
        fireVolley();
        intakeOff();
        pollenLauncher.setVelocity(0);

        // 2. collect the GARDEN: line up in front of the row, clear of the balls, then drive at the
        // wall with the intake on (the intake faces the wall) and press into the balls
        go(START_X, GARDEN_APPROACH_Y);
        go(GARDEN_X, GARDEN_APPROACH_Y);
        intakeOn = true;
        pushIntoGarden();
        go(GARDEN_X, GARDEN_APPROACH_Y);   // back off with the intake still on, for a ball at the rollers

        // 3. back to the start spot, square up on the audience wall (it resets the drift and any
        // start heading error), and shoot again from the start, where the velocity is tuned.
        // The intake keeps running all the way and through the volley: the rollers are what carry
        // the GARDEN balls up the slope to the gate (on the robot, with the intake stopped here,
        // only 1 ball reached the gate). The route back passes no other balls.
        pollenLauncher.setVelocity(POLLEN_TARGET_VELOCITY);
        spinTime.reset();
        go(START_X, START_Y + WALL_APPROACH_IN);
        forwardToWall();
        follower.hold(follower.pose());
        volleyDeadlineS = LAST_SHOT_BY_S;   // always leave time to park
        fireVolley();
        intakeOff();   // before the park route: the intake must not pick up balls on the way (G407)
        pollenLauncher.setVelocity(0);

        // 4. park in the audience half of the LOADING ZONE, off the wall (always: PARK 5 + LEAVE 3)
        go(START_X, GARDEN_Y);
        go(LANE_X, GARDEN_Y);
        go(LANE_X, PARK_Y);
        go(WALL_X + WALL_APPROACH_IN, PARK_Y);   // most of the way by path: the bump only does the last bit
        strafeToWall();
        go(PARK_X, PARK_Y);
        follower.stop();   // parked: no more holding, the wheels stop
        follower.update();

        telemetry.addData("Autonomous Step", "Complete");
        telemetry.addData("Volleys", volleyReport.toString());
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
        go(path, PATH_TIMEOUT_S);
    }

    /** Follows a path to its end or for at most timeoutS (servicing the intake), then holds its end pose. */
    private void go(Path path, double timeoutS) {
        follower.follow(path);
        ElapsedTime t = new ElapsedTime();
        track.clear();
        while (opModeIsActive() && follower.isBusy() && t.seconds() < timeoutS) {
            follower.update();
            serviceIntake();
            double moved = Math.hypot(movedX(t.seconds(), GO_STUCK_S), movedY(t.seconds(), GO_STUCK_S));
            boolean settled = t.seconds() > GO_STUCK_S && moved < GO_STUCK_IN;
            if (settled && follower.pose().distance(path.endPose()) < GO_DONE_IN) break;   // there
            if (settled && t.seconds() > 0.5 + GO_STUCK_S) break;                          // blocked
            telemetry.addData("Pose", "%.1f %.1f %.0f", follower.pose().x(), follower.pose().y(), Math.toDegrees(follower.pose().heading()));
            telemetry.addData("Volleys", volleyReport.toString());
            telemetry.update();
        }
        follower.hold(path.endPose());
    }

    /** Drives forward into the audience wall it faces and resets y there (see bumpWall). */
    private void forwardToWall() {
        bumpWall(BUMP_POWER, 0);
        Pose p = follower.pose();
        follower.setPose(new Pose(p.x(), START_Y, p.heading()));
    }

    /** Strafes right (the robot faces the audience) into our alliance wall and resets x there (see bumpWall). */
    private void strafeToWall() {
        bumpWall(0, -BUMP_POWER);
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
        track.clear();
        while (opModeIsActive() && t.seconds() < BUMP_TIMEOUT_S) {
            double err = Math.atan2(Math.sin(H - follower.pose().heading()), Math.cos(H - follower.pose().heading()));
            follower.manual(forward, left, Math.max(-0.3, Math.min(0.3, err * 1.5)));
            follower.update();
            serviceIntake();
            // stopped against the wall: how far it moved TOWARD the wall in the last BUMP_STILL_S
            // (sliding along the wall, or rocking in place, does not count)
            double toward = towardMoved(forward, left, t.seconds(), BUMP_STILL_S);
            telemetry.addData("Autonomous Step", "Wall bump");
            telemetry.addData("Moved toward the wall (in)", "%.2f", toward);
            telemetry.update();
            if (t.seconds() > 0.5 && toward < BUMP_STILL_IN) break;
        }
        follower.manual(0, 0, 0);
        follower.update();
    }

    // Recent Pinpoint positions: {time s, x, y}, for how far the robot moved lately. Cleared by each move.
    private final java.util.ArrayDeque<double[]> track = new java.util.ArrayDeque<>();

    /** Records the current position at time now (s) and returns the one from about windowS ago. */
    private double[] sinceWindow(double now, double windowS) {
        Pose p = follower.pose();
        track.addLast(new double[]{now, p.x(), p.y()});
        while (track.size() > 1 && now - track.peekFirst()[0] > windowS) track.pollFirst();
        return track.peekFirst();
    }

    private double movedX(double now, double windowS) {
        double[] a = sinceWindow(now, windowS);
        return follower.pose().x() - a[1];
    }

    /** (call right after movedX, with the same now: it reads the same record) */
    private double movedY(double now, double windowS) {
        return follower.pose().y() - track.peekFirst()[2];
    }

    /** How far (in) the robot moved in the last windowS along the robot-relative drive direction (forward, left). */
    private double towardMoved(double forward, double left, double now, double windowS) {
        double n = Math.hypot(forward, left);
        double[] a = sinceWindow(now, windowS);
        if (n < 1e-6) return 0;
        double h = follower.pose().heading();
        double ux = (forward * Math.cos(h) - left * Math.sin(h)) / n;   // the drive direction, field frame
        double uy = (forward * Math.sin(h) + left * Math.cos(h)) / n;
        return (follower.pose().x() - a[1]) * ux + (follower.pose().y() - a[2]) * uy;
    }

    /** Drives at the audience wall with the intake on for GARDEN_PUSH_S, holding the start heading. */
    private void pushIntoGarden() {
        ElapsedTime t = new ElapsedTime();
        while (opModeIsActive() && t.seconds() < GARDEN_PUSH_S) {
            double err = Math.atan2(Math.sin(H - follower.pose().heading()), Math.cos(H - follower.pose().heading()));
            follower.manual(GARDEN_PUSH_POWER, 0, Math.max(-0.3, Math.min(0.3, err * 1.5)));
            follower.update();
            serviceIntake();
            telemetry.addData("Autonomous Step", "Collecting the GARDEN");
            telemetry.update();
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

    private void intakeOff() {
        intakeOn = false;
        leftIntake.setPower(0);
        rightIntake.setPower(0);
    }

    /**
     * Fires the stored POLLEN one ball at a time: waits for the flywheel to be at speed, opens the
     * gate until the flywheel speed dips (a ball went through) or POLLEN_OPEN_MAX_S, closes it and
     * waits for the flywheel to recover before the next ball. Stops after POLLEN_SHOTS dips or
     * POLLEN_OPENINGS_MAX openings or POLLEN_EMPTY_STOP empty ones in a row, and early at
     * volleyDeadlineS (time to park).
     */
    private void fireVolley() {
        int shots = 0, empty = 0, openings = 0;
        double startS = matchTime.seconds();
        StringBuilder drops = new StringBuilder();   // flywheel drop (ticks/s) at each opening, for tuning POLLEN_DIP_TPS
        for (int opening = 0; opening < POLLEN_OPENINGS_MAX && shots < POLLEN_SHOTS
                && !(opening >= POLLEN_SHOTS && empty >= POLLEN_EMPTY_STOP)
                && opModeIsActive() && matchTime.seconds() < volleyDeadlineS; opening++) {
            openings = opening + 1;
            // wait for speed: the first ball from rest needs the spin-up, the others the recovery
            double need = POLLEN_RECOVER_VELOCITY;
            double maxWait = opening == 0 ? POLLEN_SPINUP_MAX_S : POLLEN_RECOVER_MAX_S;
            ElapsedTime wait = new ElapsedTime();
            while (opModeIsActive() && matchTime.seconds() < volleyDeadlineS
                    && ((opening == 0 && spinTime.seconds() < POLLEN_FIRST_SHOT_SPIN_S)
                        || (wait.seconds() < maxWait
                            && (pollenLauncher.getVelocity() < need || (opening > 0 && wait.seconds() < POLLEN_SHOT_GAP_S))))) {
                follower.update();
                serviceIntake();
                telemetry.addData("Autonomous Step", opening == 0 ? "Spinning up" : "Recovering speed");
                telemetry.addData("Shots", shots);
                telemetry.addData("Velocity", pollenLauncher.getVelocity());
                telemetry.addData("Drops", drops.toString());
                telemetry.update();
            }
            if (!opModeIsActive() || matchTime.seconds() >= volleyDeadlineS) { openings = opening; break; }
            double peak = pollenLauncher.getVelocity();
            pollenGate.setPosition(POLLEN_GATE_OPEN);
            ElapsedTime open = new ElapsedTime();
            boolean dipped = false;
            double low = peak;
            while (opModeIsActive() && open.seconds() < POLLEN_OPEN_MAX_S) {
                follower.update();
                serviceIntake();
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
        String why = shots >= POLLEN_SHOTS ? "all shots"
                : matchTime.seconds() >= volleyDeadlineS ? "park deadline"
                : empty >= POLLEN_EMPTY_STOP ? "empty" : "max openings";
        volleyReport.append(String.format("[%d shots/%d openings, %.1f-%.1f s, %s: %s] ",
                shots, openings, startS, matchTime.seconds(), why, drops.toString().trim()));
        waitSeconds(0.25); // let the gate close before moving
    }

}
