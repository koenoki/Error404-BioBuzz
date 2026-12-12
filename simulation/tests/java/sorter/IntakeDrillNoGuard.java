package sorter;

import com.qualcomm.robotcore.eventloop.opmode.Autonomous;

/** The same drill with the intake always on: nothing stops it at 4. */
@Autonomous(name = "Intake drill, no guard")
public class IntakeDrillNoGuard extends IntakeDrill {
    @Override
    boolean guarded() {
        return false;
    }
}
