package sorter;

import com.qualcomm.robotcore.hardware.DistanceSensor;
import com.qualcomm.robotcore.hardware.HardwareMap;
import org.firstinspires.ftc.robotcore.external.navigation.DistanceUnit;

/**
 * Test fixture (was TeamCode's mechanisms.BallCounter until the robot turned out not to have the
 * sensors yet): runs on tests/fixtures/robots/two-shooter-bot-counters.yaml, which adds them.
 *
 * Counts the POLLEN and NECTAR waiting on the sorter's two slopes, so the robot never CONTROLS
 * more than 4 SCORING ELEMENTS (G407).
 *
 * One REV 2m Distance Sensor sits at the top of each slope and looks down it. The balls roll to
 * the bottom and line up, so every ball on the slope shortens the reading by one ball diameter:
 *     balls = round((EMPTY - reading) / DIAMETER)
 * Measure EMPTY_IN on the robot with the slope empty, then check the count with 1-4 balls.
 *
 * A ball takes about 0.5 s from the intake to its slope; until then no sensor sees it. Stop the
 * intake when total() reaches LIMIT, and if overLimit() turns true anyway (a ball was already on
 * its way), fire one at once: a MOMENTARY 5th ball that is quickly reversed is not STRATEGIC.
 */
public class BallCounter {
    /** G407: no more than 4 SCORING ELEMENTS CONTROLLED at a time. */
    public static final int LIMIT = 4;

    // slope geometry (inches): reading with the slope empty, and one ball's diameter
    public static double POLLEN_EMPTY_IN = 14.0;
    public static double POLLEN_DIAMETER_IN = 2.8;
    public static double NECTAR_EMPTY_IN = 17.0;
    public static double NECTAR_DIAMETER_IN = 3.6;

    private DistanceSensor pollenSensor;
    private DistanceSensor nectarSensor;
    private int pollen;
    private int nectar;

    public void build(HardwareMap hardwareMap) {
        pollenSensor = hardwareMap.get(DistanceSensor.class, "pollen_count");
        nectarSensor = hardwareMap.get(DistanceSensor.class, "nectar_count");
    }

    /** Reads both sensors (two I2C reads, a few ms): call once per loop, then use the counts. */
    public void update() {
        pollen = count(pollenSensor.getDistance(DistanceUnit.INCH), POLLEN_EMPTY_IN, POLLEN_DIAMETER_IN);
        nectar = count(nectarSensor.getDistance(DistanceUnit.INCH), NECTAR_EMPTY_IN, NECTAR_DIAMETER_IN);
    }

    private static int count(double reading, double empty, double diameter) {
        int n = (int) Math.round((empty - reading) / diameter);
        return Math.max(0, Math.min(4, n));
    }

    public int pollen() {
        return pollen;
    }

    public int nectar() {
        return nectar;
    }

    public int total() {
        return pollen + nectar;
    }

    /** True while another ball may be taken in. */
    public boolean roomForMore() {
        return total() < LIMIT;
    }

    /** More than LIMIT held: fire one now. */
    public boolean overLimit() {
        return total() > LIMIT;
    }
}
