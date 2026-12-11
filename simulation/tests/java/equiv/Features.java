package equiv;

import com.qualcomm.robotcore.eventloop.opmode.LinearOpMode;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.function.DoubleSupplier;
import java.util.function.Supplier;

/** Features autonomous code tends to use: constructors, varargs, lambdas, initializers, maps, inner classes. */
public class Features extends LinearOpMode {
    static final double TICKS_PER_INCH = 537.7 / (Math.PI * 4.094);
    static final String[] NAMES;
    static {
        NAMES = new String[]{"left", "right"};
    }

    interface Action {
        int PRIORITY = 3;

        boolean run(double t);

        default String label() {
            return "action";
        }
    }

    static class Waypoint {
        final double x, y;
        final String tag;
        int visits;

        {
            visits = 1;
        }

        Waypoint(double x, double y) {
            this(x, y, "wp");
        }

        Waypoint(double x, double y, String tag) {
            this.x = x;
            this.y = y;
            this.tag = tag;
        }

        double dist(Waypoint o) {
            return Math.hypot(o.x - x, o.y - y);
        }
    }

    class Counter {
        int n;

        void bump() {
            n++;
            calls++;
        }
    }

    int calls = 0;

    static class Negative implements Action {
        @Override
        public boolean run(double t) {
            return t < 0;
        }

        @Override
        public String label() {
            return "anon";
        }
    }

    static class Plain implements Action {
        public boolean run(double t) {
            return true;
        }
    }

    boolean isHalf(double t) {
        return t == 0.5;
    }

    static double sum(double... xs) {
        double s = 0;
        for (double x : xs) s += x;
        return s;
    }

    static int count(String label, int... xs) {
        return label.length() + xs.length;
    }

    @Override
    public void runOpMode() {
        System.out.println(String.format("%.4f", TICKS_PER_INCH));
        System.out.println(NAMES[1] + NAMES.length);
        Waypoint a = new Waypoint(0, 0);
        Waypoint b = new Waypoint(3, 4, "goal");
        System.out.println(a.tag + " " + b.tag + " " + a.dist(b) + " " + a.visits);
        System.out.println(sum() + " " + sum(1) + " " + sum(1, 2.5, 3));
        System.out.println(count("ab", 1, 2, 3));
        final double base = 2;
        DoubleSupplier twice = () -> base * 2;
        System.out.println(twice.getAsDouble());
        Supplier<String> hello = () -> "hi " + NAMES[0];
        System.out.println(hello.get());
        Action act = t -> t > 1.0;
        System.out.println(act.run(0.5) + " " + act.run(1.5) + " " + act.label() + " " + Action.PRIORITY);
        Action named = new Negative();
        System.out.println(named.run(-1) + " " + named.label());
        Counter c = new Counter();
        c.bump();
        c.bump();
        System.out.println(c.n + " " + calls);
        List<Double> xs = new ArrayList<>();
        xs.add(1.5);
        xs.add(2.5);
        xs.add(0, 0.5);
        xs.set(2, 9.0);
        double removed = xs.remove(1);
        System.out.println(xs);
        System.out.println(String.format("%s", xs));
        System.out.println(xs + " " + removed + " " + xs.size() + " " + xs.contains(9.0) + " " + xs.indexOf(9.0));
        Map<String, Integer> scores = new HashMap<>();
        scores.put("leave", 3);
        scores.put("park", 5);
        scores.put("leave", scores.get("leave") + 1);
        System.out.println(scores.get("leave") + " " + scores.containsKey("park") + " " + scores.getOrDefault("tip", 0) + " " + scores.size());
        String acc = "";
        for (int i = 0; i < 3; i++) acc += i;
        System.out.println(acc);
        char grade = 'B';
        switch (grade) {
            case 'A':
                System.out.println("top");
                break;
            case 'B':
            case 'C':
                System.out.println("mid");
                break;
        }
        System.out.println(new Plain().label() + " " + new Plain().run(0));
        Object o = b;
        if (o instanceof Waypoint && ((Waypoint) o).x > 1) System.out.println("cast " + ((Waypoint) o).tag);
        Action half = this::isHalf;
        System.out.println(half.run(0.5) + " " + half.label());
        Counter c2 = this.new Counter();
        c2.bump();
        System.out.println(calls);
        double angle = Math.toRadians(90);
        System.out.println(String.format("%.3f %.3f", Math.sin(angle), Math.cos(angle)));
        long start = System.currentTimeMillis();
        sleep(100);
        System.out.println(System.currentTimeMillis() - start >= 100);
        System.out.println(Double.compare(1.0, 2.0) + " " + Integer.compare(5, 3) + " " + Boolean.parseBoolean("true"));
        System.out.println(Double.isNaN(0.0 / 0) + " " + Double.isInfinite(1 / 0.0));
    }
}
/* EXPECT
41.8064
right2
wp goal 5.0 1
0.0 1.0 6.5
5
4.0
hi left
false true action 3
true anon
2 2
[0.5, 9.0]
[0.5, 9.0]
[0.5, 9.0] 1.5 2 true 1
4 true 0 2
012
mid
action true
cast goal
true action
3
1.000 0.000
true
-1 1 true
true true
*/
