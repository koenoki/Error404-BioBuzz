package teleop;

import com.qualcomm.robotcore.eventloop.opmode.OpMode;
import com.qualcomm.robotcore.eventloop.opmode.TeleOp;
import com.qualcomm.robotcore.hardware.DcMotor;
import com.qualcomm.robotcore.hardware.DcMotorSimple;

/** Test TELEOP for the starter bot: mecanum drive on gamepad1's sticks; gamepad2 A shows in telemetry. */
@TeleOp(name = "Drive TeleOp (test)")
public class DriveTeleOp extends OpMode {
    DcMotor lf, rf, lb, rb;
    int presses = 0;
    boolean wasA = false;

    @Override
    public void init() {
        lf = hardwareMap.get(DcMotor.class, "left_front_drive");
        rf = hardwareMap.get(DcMotor.class, "right_front_drive");
        lb = hardwareMap.get(DcMotor.class, "left_back_drive");
        rb = hardwareMap.get(DcMotor.class, "right_back_drive");
        lf.setDirection(DcMotorSimple.Direction.REVERSE);
        lb.setDirection(DcMotorSimple.Direction.REVERSE);
    }

    @Override
    public void loop() {
        double f = -gamepad1.left_stick_y;
        double s = gamepad1.left_stick_x;
        double t = gamepad1.right_stick_x;
        lf.setPower(f + s + t);
        rf.setPower(f - s - t);
        lb.setPower(f - s + t);
        rb.setPower(f + s - t);
        if (gamepad2.a && !wasA) presses++;
        wasA = gamepad2.a;
        telemetry.addData("presses", presses);
        telemetry.update();
    }
}
