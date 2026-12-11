package equiv;

import com.qualcomm.robotcore.eventloop.opmode.LinearOpMode;

import java.util.ArrayList;
import java.util.List;
import java.util.function.Supplier;

/** Anonymous classes: captured locals, the enclosing instance, Outer.this, default methods, constructor arguments. */
public class Anonymous extends LinearOpMode {
    interface Controller {
        double calculate(double error);

        default double calculate(double error, double rate) {
            return calculate(error) - 0.1 * rate;
        }

        default Controller times(double k) {
            return new Controller() {
                @Override
                public double calculate(double error) {
                    return Controller.this.calculate(error) * k;
                }
            };
        }

        static Controller sum(Controller... cs) {
            return new Controller() {
                @Override
                public double calculate(double error) {
                    double out = 0;
                    for (Controller c : cs) out += c.calculate(error);
                    return out;
                }
            };
        }
    }

    static abstract class Counter {
        protected int count;
        final String name;

        Counter(String name, int start) {
            this.name = name;
            this.count = start;
        }

        abstract int step();

        int next() {
            count += step();
            return count;
        }
    }

    private int scale = 10;
    private final List<String> log = new ArrayList<>();

    Supplier<Integer> scaled(int base) {
        int offset = 1;
        return new Supplier<Integer>() {
            int calls = 0;

            @Override
            public Integer get() {
                calls++;
                log.add("get " + calls);
                return base * scale + offset + calls;
            }
        };
    }

    Counter counter(int step) {
        return new Counter("by" + step, 100) {
            int count = -1; // shadows Counter.count inside this body

            @Override
            int step() {
                return step;
            }

            @Override
            int next() {
                count++;
                return super.next() + count * 1000;
            }
        };
    }

    @Override
    public void runOpMode() {
        Controller p = e -> 2 * e;
        Controller d = new Controller() {
            @Override
            public double calculate(double error) {
                return error / 2;
            }
        };
        System.out.println(Controller.sum(p, d).calculate(4));
        System.out.println(p.times(3).calculate(1.5));
        System.out.println(d.times(2).calculate(3, 5));
        Supplier<Integer> s = scaled(4);
        System.out.println(s.get() + " " + s.get());
        scale = 20;
        System.out.println(s.get());
        System.out.println(log);
        Counter c = counter(5);
        System.out.println(c.next() + " " + c.next() + " " + c.name + " " + c.count);
        Runnable r = new Runnable() {
            @Override
            public void run() {
                log.clear();
                log.add("ran " + getClass().getSimpleName().isEmpty());
            }
        };
        r.run();
        System.out.println(log);
    }
}

/* EXPECT
10.0
9.0
2.5
42 43
84
[get 1, get 2, get 3]
105 1110 by5 110
[ran true]
*/
