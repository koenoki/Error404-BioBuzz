package org.firstinspires.ftc.teamcode.pedro.procedures;

import com.pedropathing.revhub.drivetrains.Mecanum;
import com.pedropathing.revhub.localizers.PinpointLocalizer;
import com.qualcomm.robotcore.eventloop.opmode.Autonomous;
import com.qualcomm.robotcore.eventloop.opmode.LinearOpMode;
import org.firstinspires.ftc.teamcode.pedro.Constants;

/** The team's ForesightTuner, every step back to back, on the simulated robot. */
@Autonomous(name = "Sim Foresight tuner")
public class SimForesightTuner extends LinearOpMode {
    @Override
    public void runOpMode() throws InterruptedException {
        ForesightTuner t = new ForesightTuner(
                h -> new PinpointLocalizer(h, Constants.localizerConfig()),
                h -> new Mecanum(h, Constants.drivetrainConfig()));
        t.host = this;
        waitForStart();
        t.run();
        requestOpModeStop();
    }
}
