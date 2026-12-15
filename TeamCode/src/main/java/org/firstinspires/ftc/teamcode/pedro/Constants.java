package org.firstinspires.ftc.teamcode.pedro;

import com.pedropathing.algorithm.Foresight;
import com.pedropathing.algorithm.ForesightConfig;
import com.pedropathing.controllers.Controller;
import com.pedropathing.follower.Follower;
import com.pedropathing.math.Matrix;
import com.pedropathing.math.Vector2D;
import com.pedropathing.revhub.drivetrains.Mecanum;
import com.pedropathing.revhub.drivetrains.MecanumConfig;
import com.pedropathing.revhub.localizers.PinpointConfig;
import com.pedropathing.revhub.localizers.PinpointLocalizer;
import com.qualcomm.hardware.gobilda.GoBildaPinpointDriver;
import com.qualcomm.robotcore.hardware.DcMotorSimple;
import com.qualcomm.robotcore.hardware.HardwareMap;

/**
 * Pedro Pathing 3 constants for two-shooter-bot (ERROR404's 18 in robot): a goBILDA Pinpoint, the starter
 * bot's mecanum drivetrain and hardware map, and the Foresight follower.
 *
 * NOT TUNED ON THE ROBOT. Pod offsets are estimates; the Foresight values are the team's
 * ForesightTuner run on the simulated two-shooter-bot (simulation/README.md, "Pedro Pathing"), so they are
 * as good as the simulator's drivetrain model. On the real robot run, in this order, and paste
 * each result over the values below:
 *   1. Pinpoint tuner   -> localizer (pod type, directions, offsets)
 *   2. Foresight tuner  -> maxAchievable*Velocity, natural*Deceleration, then the PIDs
 * Keep the Pinpoint offsets in simulation/configs/robots/two-shooter-bot.yaml in step with these.
 *
 * Frame: +x is the SHOOTER side (positive drive power), +y left, heading CCW, inches.
 */
public class Constants {

    public static PinpointConfig localizerConfig() {
        return new PinpointConfig(c -> {
            c.name.set("pinpoint");
            c.podType.set(GoBildaPinpointDriver.GoBildaOdometryPods.goBILDA_4_BAR_POD);
            c.xPodDirection.set(GoBildaPinpointDriver.EncoderDirection.FORWARD);   // (tune)
            c.yPodDirection.set(GoBildaPinpointDriver.EncoderDirection.FORWARD);   // (tune)
            c.xPodOffset.set(-3.0);   // (estimate) sideways offset of the forward pod, in
            c.yPodOffset.set(-6.5);   // (estimate) forward offset of the strafe pod, in
        });
    }

    public static MecanumConfig drivetrainConfig() {
        return new MecanumConfig(c -> {
            c.frontLeftName.set("left_front_drive");
            c.backLeftName.set("left_back_drive");
            c.frontRightName.set("right_front_drive");
            c.backRightName.set("right_back_drive");
            // as every team OpMode sets them (MecanumDrive, SimHiveGardenTwoShooterBotAuto)
            c.frontLeftDirection.set(DcMotorSimple.Direction.REVERSE);
            c.backLeftDirection.set(DcMotorSimple.Direction.REVERSE);
            c.frontRightDirection.set(DcMotorSimple.Direction.FORWARD);
            c.backRightDirection.set(DcMotorSimple.Direction.FORWARD);
        });
    }

    public static ForesightConfig followerConfig() {
        return new ForesightConfig(c -> {
            // Output of `bun sim pedro-tune --robot two-shooter-bot`: the team's ForesightTuner, every step, on
            // the simulated two-shooter-bot (12 kg estimate, 312 rpm, 104 mm wheels), 2026-12-14. NOT the real
            // robot: rerun the tuner on it. The simulator's mecanum strafes nearly as fast as it
            // drives; a real one is usually 10-20 % slower sideways.
            Controller primaryTranslationalForward = Controller.proportional(0.229);
            Controller secondaryTranslationalForward = Controller.proportional(0.0846);
            Controller primaryTranslationalLateral = Controller.proportional(0.223);
            Controller secondaryTranslationalLateral = Controller.proportional(0.0823);

            c.forwardTranslational.set(Controller.piecewise(secondaryTranslationalForward).put(2.5, primaryTranslationalForward));
            c.strafeTranslational.set(Controller.piecewise(secondaryTranslationalLateral).put(2.5, primaryTranslationalLateral));

            c.coast.set(Controller.proportionalFeedforward(0.0157));
            c.brake.set(Controller.proportionalFeedforward(0.0133));

            c.headingFeedback.set(Controller.proportional(3.90));
            c.headingBrakeCoefficients.set(Vector2D.cartesian(0.0424, 0.00267));

            c.linearBrakeCoefficients.set(Matrix.diag(0.0911, 0.0848));
            c.quadraticBrakeCoefficients.set(Matrix.diag(0.000808, 0.00108));

            c.maxAchievableForwardVelocity.set(66.0);
            c.maxAchievableStrafeVelocity.set(66.7);
            c.naturalForwardDeceleration.set(19.2);
            c.naturalStrafeDeceleration.set(14.4);
        });
    }

    public static Follower create(HardwareMap h) {
        return new Follower(
                new PinpointLocalizer(h, localizerConfig()),
                new Mecanum(h, drivetrainConfig()),
                new Foresight(followerConfig()));
    }
}
