package org.firstinspires.ftc.teamcode.sysid;

import com.qualcomm.hardware.gobilda.GoBildaPinpointDriver;
import com.qualcomm.hardware.lynx.LynxModule;
import com.qualcomm.hardware.rev.RevHubOrientationOnRobot;
import com.qualcomm.robotcore.eventloop.opmode.LinearOpMode;
import com.qualcomm.robotcore.eventloop.opmode.TeleOp;
import com.qualcomm.robotcore.hardware.DcMotor;
import com.qualcomm.robotcore.hardware.DcMotorEx;
import com.qualcomm.robotcore.hardware.DcMotorSimple;
import com.qualcomm.robotcore.hardware.IMU;
import com.qualcomm.robotcore.hardware.PIDFCoefficients;
import com.qualcomm.robotcore.hardware.VoltageSensor;
import com.qualcomm.robotcore.util.ElapsedTime;

import org.firstinspires.ftc.robotcore.external.navigation.AngleUnit;
import org.firstinspires.ftc.robotcore.external.navigation.DistanceUnit;
import org.firstinspires.ftc.robotcore.external.navigation.Pose2D;

import java.io.File;
import java.io.FileWriter;
import java.io.IOException;
import java.util.List;
import java.util.Locale;

/**
 * System identification for the simulator (see simulation/doc/CALIBRATION.md).
 *
 * Drives a fixed sequence of open-loop tests and logs every loop to a CSV file in
 * /sdcard/FIRST/sysid/: slow power ramps and power steps forward/back, sideways and turning,
 * two mixed motions that are kept out of the fit to check it, then each launcher's spin-up,
 * coast-down and velocity (PIDF) steps. `bun sim sysid fit <file>` fits the simulator's robot
 * model to the log, and `bun sim sysid overlay <file>` shows the simulated and real paths together.
 *
 * Needs a clear, flat area of about 2 m x 2 m (tiles, like the field). Put the robot in the middle,
 * facing along one side of the area. Press STOP at any time; the log is saved anyway.
 *
 * The robot drives open loop (RUN_WITHOUT_ENCODER) with every motor direction set to FORWARD, so the
 * logged powers, positions and velocities are in each motor's own direction.
 */
@TeleOp(name = "Sim: System ID", group = "sim")
public class SimSysId extends LinearOpMode {
    // ------------------------------------------------------------------ settings

    static final boolean RUN_DRIVE = true;
    static final boolean RUN_LAUNCHERS = true;

    /** Drive motors: left front, right front, left back, right back. */
    static final String[] DRIVE = {"left_front_drive", "right_front_drive", "left_back_drive", "right_back_drive"};
    /** +1 if positive motor power drives that wheel forward (our code sets the left side REVERSE). */
    static final double[] DRIVE_SIGN = {-1, 1, -1, 1};

    /** Launcher motors (missing ones are skipped). */
    static final String[] LAUNCHERS = {"pollen_launcher", "nectar_launcher"};
    /** +1 if positive motor power spins that launcher in its launching direction. */
    static final double[] LAUNCHER_SIGN = {1, -1};
    /** Velocity steps to test (ticks/s, launching direction) with the PIDF our code uses. */
    static final double[] LAUNCHER_TARGETS = {1225, 1500};
    static final double LAUNCHER_P = 40, LAUNCHER_I = 0, LAUNCHER_D = 0, LAUNCHER_F = 12.5;

    /** How the Control Hub is mounted (only matters if an IMU named "imu" is configured). */
    static final RevHubOrientationOnRobot.LogoFacingDirection IMU_LOGO = RevHubOrientationOnRobot.LogoFacingDirection.UP;
    static final RevHubOrientationOnRobot.UsbFacingDirection IMU_USB = RevHubOrientationOnRobot.UsbFacingDirection.FORWARD;

    static final String DIR = "/sdcard/FIRST/sysid";

    // ------------------------------------------------------------------ state

    private final DcMotorEx[] drive = new DcMotorEx[4];
    private DcMotorEx[] launchers;
    private IMU imu;
    private GoBildaPinpointDriver pinpoint;
    private VoltageSensor battery;
    private List<LynxModule> hubs;
    private final ElapsedTime clock = new ElapsedTime();

    /** Commands for the next loop, in each motor's own direction. */
    private final double[] drivePower = new double[4];
    private double[] launcherPower;
    /** Velocity target (ticks/s) per launcher, used when launcherVelocityMode is set. */
    private double[] launcherVelocity;
    private boolean[] launcherVelocityMode;

    private final StringBuilder rows = new StringBuilder();
    private final StringBuilder segments = new StringBuilder();
    private int segment = -1;
    private int rowCount = 0;

    @Override
    public void runOpMode() {
        for (int i = 0; i < 4; i++) {
            drive[i] = hardwareMap.get(DcMotorEx.class, DRIVE[i]);
            drive[i].setDirection(DcMotorSimple.Direction.FORWARD);
            drive[i].setMode(DcMotor.RunMode.STOP_AND_RESET_ENCODER);
            drive[i].setMode(DcMotor.RunMode.RUN_WITHOUT_ENCODER);
            drive[i].setZeroPowerBehavior(DcMotor.ZeroPowerBehavior.BRAKE);
        }
        launchers = new DcMotorEx[LAUNCHERS.length];
        launcherPower = new double[LAUNCHERS.length];
        launcherVelocity = new double[LAUNCHERS.length];
        launcherVelocityMode = new boolean[LAUNCHERS.length];
        for (int i = 0; i < LAUNCHERS.length; i++) {
            launchers[i] = hardwareMap.tryGet(DcMotorEx.class, LAUNCHERS[i]);
            if (launchers[i] == null) continue;
            launchers[i].setDirection(DcMotorSimple.Direction.FORWARD);
            launchers[i].setMode(DcMotor.RunMode.STOP_AND_RESET_ENCODER);
            launchers[i].setMode(DcMotor.RunMode.RUN_WITHOUT_ENCODER);
            launchers[i].setZeroPowerBehavior(DcMotor.ZeroPowerBehavior.FLOAT);
            launchers[i].setPIDFCoefficients(DcMotor.RunMode.RUN_USING_ENCODER,
                    new PIDFCoefficients(LAUNCHER_P, LAUNCHER_I, LAUNCHER_D, LAUNCHER_F));
        }
        imu = hardwareMap.tryGet(IMU.class, "imu");
        if (imu != null) {
            imu.initialize(new IMU.Parameters(new RevHubOrientationOnRobot(IMU_LOGO, IMU_USB)));
            imu.resetYaw();
        }
        pinpoint = hardwareMap.tryGet(GoBildaPinpointDriver.class, "pinpoint");
        if (pinpoint != null) pinpoint.resetPosAndIMU();
        battery = hardwareMap.voltageSensor.iterator().next();
        hubs = hardwareMap.getAll(LynxModule.class);
        for (LynxModule hub : hubs) hub.setBulkCachingMode(LynxModule.BulkCachingMode.MANUAL);

        telemetry.addLine("System ID for the simulator");
        telemetry.addLine("Needs a clear 2 m x 2 m area; put the robot in the middle.");
        telemetry.addLine("Drives about 50 s, then spins each launcher for about 17 s.");
        telemetry.addData("IMU", imu != null ? "yes" : "no");
        telemetry.addData("Pinpoint", pinpoint != null ? "yes" : "no");
        telemetry.addLine("STOP aborts; the log is still saved.");
        telemetry.update();

        waitForStart();
        clock.reset();
        try {
            if (RUN_DRIVE) driveTests();
            if (RUN_LAUNCHERS) launcherTests();
        } finally {
            stopAll();
            save();
        }
    }

    // ------------------------------------------------------------------ tests

    private void driveTests() {
        // slow triangle ramps (quasi-static), there and back so the robot ends near its start
        driveFor("ramp_fwd", 3.0, 0.4, 0, 0, true);
        driveFor("ramp_back", 3.0, -0.4, 0, 0, true);
        driveFor("ramp_left", 3.0, 0, 0.4, 0, true);
        driveFor("ramp_right", 3.0, 0, -0.4, 0, true);
        driveFor("ramp_ccw", 3.0, 0, 0, 0.4, true);
        driveFor("ramp_cw", 3.0, 0, 0, -0.4, true);
        // power steps: acceleration, top speed and braking
        double[] powers = {0.3, 0.6, 0.9};
        for (double p : powers) stepPair("fwd", p, 0, 0, 0.8);
        for (double p : powers) stepPair("left", 0, p, 0, 0.8);
        for (double p : new double[] {0.3, 0.6}) stepPair("ccw", 0, 0, p, 1.0);
        // mixed motions, kept out of the fit to check it
        stepPair("check_arc", 0.5, 0, 0.3, 1.5);
        stepPair("check_diag", 0.5, 0.5, 0, 1.0);
    }

    private void stepPair(String name, double fwd, double left, double turn, double seconds) {
        double size = Math.max(Math.abs(fwd), Math.max(Math.abs(left), Math.abs(turn)));
        String tag = name + "_" + String.format(Locale.US, "%.1f", size);
        driveFor(tag, seconds, fwd, left, turn, false);
        driveFor(tag + "_rest", 0.7, 0, 0, 0, false);
        driveFor(tag + "_back", seconds, -fwd, -left, -turn, false);
        driveFor(tag + "_back_rest", 0.7, 0, 0, 0, false);
    }

    /**
     * Drives with a robot-relative command (forward, left, counter-clockwise turn) for `seconds`.
     * With `triangle`, the command ramps from 0 up to the given value at half time and back to 0.
     */
    private void driveFor(String name, double seconds, double fwd, double left, double turn, boolean triangle) {
        beginSegment(name, "drive");
        double t0 = clock.seconds();
        while (opModeIsActive()) {
            double s = clock.seconds() - t0;
            if (s >= seconds) break;
            double k = triangle ? 1 - Math.abs(2 * s / seconds - 1) : 1;
            setDrive(fwd * k, left * k, turn * k);
            loopOnce();
        }
        setDrive(0, 0, 0);
    }

    private void launcherTests() {
        for (int i = 0; i < launchers.length; i++) {
            if (launchers[i] == null) continue;
            String n = LAUNCHERS[i];
            launcherPowerFor(i, n + "_power_0.5", 2.5, 0.5);
            launcherPowerFor(i, n + "_power_1.0", 2.5, 1.0);
            launcherPowerFor(i, n + "_coast", 4.0, 0);
            for (double v : LAUNCHER_TARGETS) launcherVelocityFor(i, n + "_velocity_" + (int) v, 2.5, v);
            launcherVelocityFor(i, n + "_velocity_0", 2.5, 0);
            launcherPowerFor(i, n + "_rest", 1.0, 0);
        }
    }

    /** Open-loop power in the launching direction; 0 lets the flywheel coast (FLOAT). */
    private void launcherPowerFor(int i, String name, double seconds, double power) {
        beginSegment(name, "launcher:" + LAUNCHERS[i]);
        launchers[i].setMode(DcMotor.RunMode.RUN_WITHOUT_ENCODER);
        launcherVelocityMode[i] = false;
        launcherPower[i] = LAUNCHER_SIGN[i] * power;
        runFor(seconds);
        launcherPower[i] = 0;
    }

    /** Velocity control (the hub's PIDF) at a target in the launching direction. */
    private void launcherVelocityFor(int i, String name, double seconds, double ticksPerSecond) {
        beginSegment(name, "launcher:" + LAUNCHERS[i]);
        launchers[i].setMode(DcMotor.RunMode.RUN_USING_ENCODER);
        launcherVelocityMode[i] = true;
        launcherVelocity[i] = LAUNCHER_SIGN[i] * ticksPerSecond;
        runFor(seconds);
    }

    private void runFor(double seconds) {
        double t0 = clock.seconds();
        while (opModeIsActive() && clock.seconds() - t0 < seconds) loopOnce();
    }

    // ------------------------------------------------------------------ hardware and logging

    /** Mecanum mix of a robot-relative command into motor powers (motor directions applied). */
    private void setDrive(double fwd, double left, double turn) {
        double lf = fwd - left - turn;
        double rf = fwd + left + turn;
        double lb = fwd + left - turn;
        double rb = fwd - left + turn;
        double max = Math.max(1.0, Math.max(Math.max(Math.abs(lf), Math.abs(rf)), Math.max(Math.abs(lb), Math.abs(rb))));
        drivePower[0] = DRIVE_SIGN[0] * lf / max;
        drivePower[1] = DRIVE_SIGN[1] * rf / max;
        drivePower[2] = DRIVE_SIGN[2] * lb / max;
        drivePower[3] = DRIVE_SIGN[3] * rb / max;
    }

    private void beginSegment(String name, String kind) {
        segment++;
        segments.append("# seg,").append(segment).append(',').append(name).append(',').append(kind).append('\n');
        telemetry.addData("Test", name);
        telemetry.addData("Time", "%.1f s", clock.seconds());
        telemetry.update();
    }

    /**
     * One loop: read every sensor, write the commands, log a row. Each group of readings is
     * timestamped right after it is read (t: encoders, one bulk read per hub; ti: IMU; tp: Pinpoint),
     * and tc after the commands are written, so the fit can line up cause and effect to the
     * millisecond.
     */
    private void loopOnce() {
        for (LynxModule hub : hubs) hub.clearBulkCache();
        StringBuilder row = new StringBuilder();
        for (int i = 0; i < 4; i++) {
            row.append(',').append(drivePower[i]).append(',').append(drive[i].getCurrentPosition()).append(',').append(drive[i].getVelocity());
        }
        StringBuilder launcherRow = new StringBuilder();
        for (int i = 0; i < launchers.length; i++) {
            if (launchers[i] == null) continue;
            launcherRow.append(',').append(launcherVelocityMode[i] ? 1 : 0).append(',').append(launcherPower[i]).append(',').append(launcherVelocity[i]);
            launcherRow.append(',').append(launchers[i].getCurrentPosition()).append(',').append(launchers[i].getVelocity());
        }
        double t = clock.seconds();
        double volts = battery.getVoltage();
        double ti = t;
        if (imu != null) {
            double yaw = imu.getRobotYawPitchRollAngles().getYaw(AngleUnit.DEGREES);
            double rate = imu.getRobotAngularVelocity(AngleUnit.DEGREES).zRotationRate;
            ti = clock.seconds();
            row.append(',').append(yaw).append(',').append(rate);
        } else {
            row.append(",,");
        }
        double tp = ti;
        if (pinpoint != null) {
            pinpoint.update();
            Pose2D p = pinpoint.getPosition();
            tp = clock.seconds();
            row.append(',').append(p.getX(DistanceUnit.MM)).append(',').append(p.getY(DistanceUnit.MM)).append(',').append(p.getHeading(AngleUnit.RADIANS));
        } else {
            row.append(",,,");
        }
        // commands are written after the reads, as in a normal robot loop
        for (int i = 0; i < 4; i++) drive[i].setPower(drivePower[i]);
        for (int i = 0; i < launchers.length; i++) {
            if (launchers[i] == null) continue;
            if (launcherVelocityMode[i]) launchers[i].setVelocity(launcherVelocity[i]);
            else launchers[i].setPower(launcherPower[i]);
        }
        double tc = clock.seconds();
        rows.append(t).append(',').append(ti).append(',').append(tp).append(',').append(tc).append(',').append(segment).append(',').append(volts);
        rows.append(row).append(launcherRow).append('\n');
        rowCount++;
    }

    private void stopAll() {
        for (int i = 0; i < 4; i++) drive[i].setPower(0);
        for (int i = 0; i < launchers.length; i++) if (launchers[i] != null) launchers[i].setPower(0);
    }

    private String header() {
        StringBuilder h = new StringBuilder();
        h.append("# sysid,2\n");
        h.append("# loops,").append(rowCount).append('\n');
        h.append("# drive");
        for (int i = 0; i < 4; i++) h.append(',').append(DRIVE[i]);
        h.append('\n');
        h.append("# pidf,").append(LAUNCHER_P).append(',').append(LAUNCHER_I).append(',').append(LAUNCHER_D).append(',').append(LAUNCHER_F).append('\n');
        h.append("# imu,").append(imu != null ? "yes" : "no").append('\n');
        h.append("# pinpoint,").append(pinpoint != null ? "yes" : "no").append('\n');
        h.append(segments);
        h.append("t,ti,tp,tc,seg,vbat");
        for (int i = 0; i < 4; i++) {
            h.append(",pw.").append(DRIVE[i]).append(",pos.").append(DRIVE[i]).append(",vel.").append(DRIVE[i]);
        }
        h.append(",imu.yaw,imu.rate,pp.x,pp.y,pp.h");
        for (int i = 0; i < launchers.length; i++) {
            if (launchers[i] == null) continue;
            String n = LAUNCHERS[i];
            h.append(",mode.").append(n).append(",pw.").append(n).append(",vt.").append(n).append(",pos.").append(n).append(",vel.").append(n);
        }
        h.append('\n');
        return h.toString();
    }

    private void save() {
        String name = "sysid_" + System.currentTimeMillis() + ".csv";
        try {
            File dir = new File(DIR);
            dir.mkdirs();
            File file = new File(dir, name);
            FileWriter out = new FileWriter(file);
            out.write(header());
            out.write(rows.toString());
            out.close();
            telemetry.addData("Saved", file.getPath());
            telemetry.addData("Loops", rowCount);
        } catch (IOException e) {
            telemetry.addData("Save failed", e.getMessage());
        }
        telemetry.update();
    }
}
