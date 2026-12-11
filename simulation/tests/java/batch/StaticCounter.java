package batch;

import com.qualcomm.robotcore.eventloop.opmode.Autonomous;
import com.qualcomm.robotcore.eventloop.opmode.LinearOpMode;
import com.qualcomm.robotcore.hardware.DcMotor;

/**
 * Keeps a static count of its runs. In a batch every match must see a fresh class (count 1), or
 * results would depend on which matches a worker ran before. On the first run it drives off the
 * wall (LEAVE, 3 points); on any later run it stays put (0 points).
 */
@Autonomous(name = "Static counter")
public class StaticCounter extends LinearOpMode {
    static int runs = 0;

    @Override
    public void runOpMode() {
        runs++;
        DcMotor[] m = {
                hardwareMap.get(DcMotor.class, "left_front_drive"), hardwareMap.get(DcMotor.class, "left_back_drive"),
                hardwareMap.get(DcMotor.class, "right_front_drive"), hardwareMap.get(DcMotor.class, "right_back_drive")};
        m[0].setDirection(DcMotor.Direction.REVERSE);
        m[1].setDirection(DcMotor.Direction.REVERSE);
        waitForStart();
        System.out.println("run " + runs);
        if (runs == 1) {
            for (DcMotor x : m) x.setPower(0.4);
            sleep(500);
            for (DcMotor x : m) x.setPower(0);
        }
    }
}
