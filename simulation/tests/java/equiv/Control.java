package equiv;

import com.qualcomm.robotcore.eventloop.opmode.LinearOpMode;
import com.qualcomm.robotcore.util.ElapsedTime;

import java.util.ArrayList;
import java.util.List;
import java.util.Random;

/** Control flow, enums, classes and interfaces, overloads, arrays, collections, exceptions. */
public class Control extends LinearOpMode {
    enum Step {
        DRIVE(1.5), TURN(0.5), SHOOT(2.0);

        final double seconds;

        Step(double s) {
            seconds = s;
        }

        double twice() {
            return seconds * 2;
        }
    }

    interface Shape {
        double area();
    }

    static class Rect implements Shape {
        protected final double w, h;

        Rect(double w, double h) {
            this.w = w;
            this.h = h;
        }

        public double area() {
            return w * h;
        }

        @Override
        public String toString() {
            return "Rect(" + w + "x" + h + ")";
        }
    }

    static class Square extends Rect {
        Square(double s) {
            super(s, s);
        }

        @Override
        public double area() {
            return super.area() + 0;
        }

        @Override
        public String toString() {
            return "Square " + w;
        }
    }

    static int counter = 10;
    int instanceField = counter++;

    static String describe(int x) {
        return "int " + x;
    }

    static String describe(double x) {
        return "double " + x;
    }

    static String describe(String s) {
        return "string " + s;
    }

    @Override
    public void runOpMode() {
        for (int i = 0; i < 3; i++) {
            switch (i) {
                case 0:
                    System.out.println("zero");
                case 1:
                    System.out.println("one-or-fall");
                    break;
                default:
                    System.out.println("other " + i);
            }
        }
        String name = "TURN";
        switch (name) {
            case "DRIVE" -> System.out.println("drive!");
            case "TURN", "SPIN" -> System.out.println("turn!");
            default -> System.out.println("?");
        }
        for (Step s : Step.values()) System.out.println(s + " " + s.ordinal() + " " + s.seconds + " " + s.twice());
        Step st = Step.valueOf("SHOOT");
        switch (st) {
            case SHOOT:
                System.out.println("bang");
                break;
            default:
                System.out.println("no");
        }
        System.out.println(st == Step.SHOOT);
        System.out.println(st.name().toLowerCase());
        outer:
        for (int i = 0; i < 5; i++) {
            for (int j = 0; j < 5; j++) {
                if (j == 3) continue outer;
                if (i == 2) break outer;
                System.out.print(" " + (i * 10 + j));
            }
        }
        System.out.println();
        int k = 0;
        while (true) {
            if (++k >= 4) break;
        }
        System.out.println(k);
        do {
            k--;
        } while (k > 0);
        System.out.println(k);
        System.out.println(describe(3));
        System.out.println(describe(3.0));
        System.out.println(describe('a'));
        System.out.println(describe("s"));
        System.out.println(describe(3L));
        List<Shape> shapes = new ArrayList<>();
        shapes.add(new Rect(2, 3));
        shapes.add(new Square(2));
        double total = 0;
        for (Shape sh : shapes) {
            total += sh.area();
            System.out.println(sh);
        }
        System.out.println(total);
        System.out.println(shapes.size() + " " + (shapes.get(1) instanceof Rect));
        System.out.println(new Control().instanceField + " " + instanceField + " " + counter);
        int[] arr = new int[3];
        arr[1] = 5;
        System.out.println(arr[0] + arr[1] + arr.length);
        double[][] grid = new double[2][3];
        grid[1][2] = 1.5;
        System.out.println(grid[1][2] + grid[0][0]);
        int[] lit = {3, 1, 2};
        int sum = 0;
        for (int v : lit) sum += v;
        System.out.println(sum);
        try {
            int z = arr[3];
            System.out.println("unreachable " + z);
        } catch (ArrayIndexOutOfBoundsException e) {
            System.out.println("caught AIOOBE");
        }
        try {
            int zero = 0;
            System.out.println(5 / zero);
        } catch (ArithmeticException e) {
            System.out.println("caught " + e.getMessage());
        } finally {
            System.out.println("finally");
        }
        try {
            throw new IllegalStateException("bad state");
        } catch (RuntimeException e) {
            System.out.println(e.getMessage());
        }
        String sNull = null;
        try {
            sNull.length();
        } catch (NullPointerException e) {
            System.out.println("NPE");
        }
        int t = 5;
        String r = t > 3 ? "big" : "small";
        System.out.println(r);
        Random r0 = new Random(0);
        System.out.println(r0.nextInt());
        System.out.println(r0.nextDouble() >= 0);
        System.out.println(new Random(42).nextInt());
        System.out.println(new Random(42).nextInt(10));
        System.out.println(new Random(0).nextDouble());
        ElapsedTime timer = new ElapsedTime();
        sleep(250);
        System.out.println(String.format("%.2f", timer.seconds()));
    }
}
/* EXPECT
zero
one-or-fall
one-or-fall
other 2
turn!
DRIVE 0 1.5 3.0
TURN 1 0.5 1.0
SHOOT 2 2.0 4.0
bang
true
shoot
 0 1 2 10 11 12
4
0
int 3
double 3.0
int 97
string s
double 3.0
Rect(2.0x3.0)
Square 2.0
10.0
2 true
11 10 12
8
1.5
6
caught AIOOBE
caught / by zero
finally
bad state
NPE
big
-1155484576
true
-1170105035
0
0.730967787376657
0.25
*/
