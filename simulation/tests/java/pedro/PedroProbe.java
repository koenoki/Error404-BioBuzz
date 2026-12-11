package pedro;

import com.pedropathing.algorithm.Foresight;
import com.pedropathing.algorithm.ForesightConfig;
import com.pedropathing.controllers.Controller;
import com.pedropathing.follower.Follower;
import com.pedropathing.math.Matrix;
import com.pedropathing.math.Pose;
import com.pedropathing.math.Vector2D;
import com.pedropathing.paths.Path;
import com.pedropathing.revhub.drivetrains.Mecanum;
import com.pedropathing.revhub.drivetrains.MecanumConfig;
import com.pedropathing.revhub.localizers.PinpointConfig;
import com.pedropathing.revhub.localizers.PinpointLocalizer;
import com.qualcomm.hardware.gobilda.GoBildaPinpointDriver;
import com.qualcomm.robotcore.eventloop.opmode.Autonomous;
import com.qualcomm.robotcore.eventloop.opmode.LinearOpMode;
import com.qualcomm.robotcore.hardware.DcMotorSimple;
import com.qualcomm.robotcore.util.ElapsedTime;

import static com.pedropathing.api.Paths.curve;
import static com.pedropathing.api.Paths.line;

/**
 * Pedro Pathing 3 on the simulated starter bot with a Pinpoint: a line, a tangent curve, then
 * holding a pose. Constants are rough values for the starter bot, not a tuned set.
 */
@Autonomous(name = "Pedro probe")
public class PedroProbe extends LinearOpMode {
    static Follower createFollower(com.qualcomm.robotcore.hardware.HardwareMap hardwareMap) {
        return new Follower(
                new PinpointLocalizer(hardwareMap, new PinpointConfig(c -> {
                    c.name.set("pinpoint");
                    c.xPodDirection.set(GoBildaPinpointDriver.EncoderDirection.FORWARD);
                    c.yPodDirection.set(GoBildaPinpointDriver.EncoderDirection.FORWARD);
                    c.xPodOffset.set(-3.0);
                    c.yPodOffset.set(-6.5);
                })),
                new Mecanum(hardwareMap, new MecanumConfig(c -> {
                    c.frontLeftName.set("left_front_drive");
                    c.backLeftName.set("left_back_drive");
                    c.frontRightName.set("right_front_drive");
                    c.backRightName.set("right_back_drive");
                    c.frontLeftDirection.set(DcMotorSimple.Direction.REVERSE);
                    c.backLeftDirection.set(DcMotorSimple.Direction.REVERSE);
                    c.frontRightDirection.set(DcMotorSimple.Direction.FORWARD);
                    c.backRightDirection.set(DcMotorSimple.Direction.FORWARD);
                })),
                new Foresight(new ForesightConfig(c -> {
                    c.headingFeedback.set(Controller.pid(1.0, 0, 0.05));
                    c.forwardTranslational.set(Controller.pid(0.1, 0, 0.01));
                    c.strafeTranslational.set(Controller.pid(0.1, 0, 0.01));
                    c.brake.set(Controller.pid(0.05, 0, 0));
                    c.coast.set(Controller.pid(0.05, 0, 0));
                    c.linearBrakeCoefficients.set(Matrix.diag(0.1, 0.1));
                    c.quadraticBrakeCoefficients.set(Matrix.diag(0.002, 0.002));
                    c.headingBrakeCoefficients.set(Vector2D.cartesian(0.1, 0.01));
                    c.maxAchievableForwardVelocity.set(60.0);
                    c.maxAchievableStrafeVelocity.set(50.0);
                    c.naturalForwardDeceleration.set(100.0);
                    c.naturalStrafeDeceleration.set(100.0);
                })));
    }

    @Override
    public void runOpMode() {
        Follower f = createFollower(hardwareMap);
        Path[] paths = {
                line(new Pose(0, 0, 0), new Pose(24, 0, 0)).constant(0),
                curve(new Pose(24, 0), new Pose(48, 0), new Pose(48, 24)).tangent(),
        };
        waitForStart();
        ElapsedTime timer = new ElapsedTime();
        for (Path p : paths) {
            f.follow(p);
            while (opModeIsActive() && f.isBusy() && timer.seconds() < 8) f.update();
            Pose at = f.localizer.state().pose();
            System.out.printf("end %.1f %.1f %.0f t=%.1f%n", at.x(), at.y(), Math.toDegrees(at.heading()), timer.seconds());
        }
        f.hold(new Pose(48, 24, Math.PI / 2));
        while (opModeIsActive() && timer.seconds() < 6) f.update();
        Pose at = f.localizer.state().pose();
        System.out.printf("hold %.1f %.1f %.0f%n", at.x(), at.y(), Math.toDegrees(at.heading()));
    }
}
