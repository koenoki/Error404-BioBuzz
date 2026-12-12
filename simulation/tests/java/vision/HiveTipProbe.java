package vision;

import com.qualcomm.robotcore.eventloop.opmode.Autonomous;
import com.qualcomm.robotcore.eventloop.opmode.LinearOpMode;
import com.qualcomm.robotcore.util.ElapsedTime;
import org.firstinspires.ftc.teamcode.mechanisms.HiveTipDetector;

/**
 * Sits at its start facing our HIVE and asks TeamCode's HiveTipDetector, twice: at 2 s and at
 * 10 s after START. Learns the raised CELL in an INIT loop (as SimHiveGardenVisionAuto does).
 */
@Autonomous(name = "Hive tip probe")
public class HiveTipProbe extends LinearOpMode {
    @Override
    public void runOpMode() {
        HiveTipDetector hive = new HiveTipDetector();
        hive.init(hardwareMap);
        while (opModeInInit()) {
            hive.learnBaseline();
            sleep(20);
        }
        waitForStart();
        ElapsedTime sinceStart = new ElapsedTime();
        System.out.println("baseline " + hive.hasBaseline());
        sleep(2000);
        System.out.println("look1 " + hive.isTipped(0.6) + " " + hive.lastLook());
        sleep(Math.max(0, (long) (10000 - sinceStart.milliseconds())));
        System.out.println("look2 " + hive.isTipped(0.6) + " " + hive.lastLook());
        hive.stop();
    }
}
