package sorter;

import com.qualcomm.robotcore.eventloop.opmode.Autonomous;
import com.qualcomm.robotcore.eventloop.opmode.LinearOpMode;
import com.qualcomm.robotcore.hardware.DcMotor;
import com.qualcomm.robotcore.hardware.DcMotorEx;
import com.qualcomm.robotcore.hardware.Servo;
import com.qualcomm.robotcore.util.ElapsedTime;
import org.firstinspires.ftc.teamcode.mechanisms.BallCounter;

/**
 * two-shooter-bot drill: fire POLLEN until 2 are left (counted by the slope sensor), then back slowly over
 * a row of NECTAR with the intake on. With the guard, the intake stops once 4 are counted, and a
 * 5th that was already on its way down the sorter is dropped out of the idle POLLEN shooter.
 */
@Autonomous(name = "Intake drill")
public class IntakeDrill extends LinearOpMode {
    DcMotor lf, rf, lb, rb, leftIntake, rightIntake;
    final BallCounter balls = new BallCounter();

    boolean guarded() {
        return true;
    }

    void drive(double p) {
        lf.setPower(p);
        rf.setPower(p);
        lb.setPower(p);
        rb.setPower(p);
    }

    @Override
    public void runOpMode() {
        lf = hardwareMap.get(DcMotor.class, "left_front_drive");
        rf = hardwareMap.get(DcMotor.class, "right_front_drive");
        lb = hardwareMap.get(DcMotor.class, "left_back_drive");
        rb = hardwareMap.get(DcMotor.class, "right_back_drive");
        lf.setDirection(DcMotor.Direction.REVERSE);
        lb.setDirection(DcMotor.Direction.REVERSE);
        leftIntake = hardwareMap.get(DcMotor.class, "left_intake");
        rightIntake = hardwareMap.get(DcMotor.class, "right_intake");
        rightIntake.setDirection(DcMotor.Direction.REVERSE);
        DcMotorEx launcher = hardwareMap.get(DcMotorEx.class, "pollen_launcher");
        launcher.setMode(DcMotor.RunMode.RUN_USING_ENCODER);
        Servo gate = hardwareMap.get(Servo.class, "pollen_gate");
        gate.setPosition(0.0);
        balls.build(hardwareMap);
        waitForStart();

        // fire until 2 POLLEN are left
        launcher.setVelocity(1125);
        sleep(1500);
        ElapsedTime t = new ElapsedTime();
        gate.setPosition(0.3);
        while (opModeIsActive() && t.seconds() < 3) {
            balls.update();
            if (balls.pollen() <= 2) break;
        }
        gate.setPosition(0.0);
        launcher.setVelocity(0);
        sleep(500);

        // back over the NECTAR with the intake on
        t.reset();
        drive(-0.2);
        while (opModeIsActive() && t.seconds() < 2.5) {
            balls.update();
            double power = !guarded() || balls.roomForMore() ? 1.0 : 0.0;
            leftIntake.setPower(power);
            rightIntake.setPower(power);
            if (guarded() && balls.overLimit()) {
                // a 5th was already on its way down: drop one POLLEN out of the idle shooter at once
                int before = balls.pollen();
                ElapsedTime drop = new ElapsedTime();
                gate.setPosition(0.3);
                while (opModeIsActive() && drop.seconds() < 1.0 && balls.pollen() >= before) balls.update();
                gate.setPosition(0.0);
            }
            telemetry.addData("balls", "%d POLLEN %d NECTAR", balls.pollen(), balls.nectar());
            telemetry.update();
        }
        drive(0);
        sleep(1500);
        leftIntake.setPower(0);
        rightIntake.setPower(0);
        balls.update();
        telemetry.addData("final", "%d POLLEN %d NECTAR", balls.pollen(), balls.nectar());
        telemetry.update();
    }
}
