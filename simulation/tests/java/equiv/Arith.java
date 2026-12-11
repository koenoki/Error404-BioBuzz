package equiv;

import com.qualcomm.robotcore.eventloop.opmode.LinearOpMode;

/** Integer/floating arithmetic, casts, overflow, shifts, compound assignment, number printing. */
public class Arith extends LinearOpMode {
    @Override
    public void runOpMode() {
        int a = 7, b = -2;
        System.out.println(a / b);
        System.out.println(a % b);
        System.out.println(-7 / 2);
        System.out.println(-7 % 2);
        System.out.println(Math.floorMod(-7, 2));
        System.out.println(Math.floorDiv(-7, 2));
        int big = Integer.MAX_VALUE;
        System.out.println(big + 1);
        System.out.println(big * 2);
        System.out.println(46341 * 46341);
        long wide = big;
        System.out.println(wide * 2);
        System.out.println((long) 1e12);
        System.out.println((int) 3.99);
        System.out.println((int) -3.99);
        System.out.println((int) 1e10);
        System.out.println((int) Double.NaN);
        System.out.println((short) 40000);
        System.out.println((byte) 200);
        char c = 'A';
        c += 2;
        System.out.println(c);
        System.out.println(c + 1);
        System.out.println((char) (c + 1));
        int x = 5;
        x *= 1.5;
        System.out.println(x);
        x /= 2;
        x -= 0.5;
        System.out.println(x);
        x++;
        x += x++ + ++x;
        System.out.println(x);
        System.out.println(-8 >> 1);
        System.out.println(-8 >>> 28);
        System.out.println(1 << 33);
        System.out.println(5 & 3 | 8 ^ 2);
        System.out.println(~5);
        System.out.println(Math.round(2.5));
        System.out.println(Math.round(-2.5));
        System.out.println(Math.round(2.4f));
        System.out.println(Math.abs(Integer.MIN_VALUE));
        System.out.println(10 / 4 * 2.0);
        System.out.println(10 / 4.0);
        System.out.println(1 / 3.0);
        double d = 0.1 + 0.2;
        System.out.println(d);
        System.out.println(1e7);
        System.out.println(1234567.0);
        System.out.println(0.001);
        System.out.println(0.0001);
        System.out.println(100.0);
        System.out.println(-0.0);
        System.out.println(1.0 / 0);
        System.out.println(0.0 / 0);
        System.out.println(12345678.9);
        float f = 0.1f;
        System.out.println(f);
        System.out.println((float) Math.PI);
        System.out.println(Math.PI);
        System.out.println(Integer.MAX_VALUE);
        System.out.println(Integer.MIN_VALUE);
        System.out.println(Double.MAX_VALUE);
        System.out.println("x" + 1 + 2);
        System.out.println(1 + 2 + "x");
        System.out.println("d" + 1.0);
        System.out.println("c" + 'a');
        System.out.println('a' + 'b');
        System.out.println("b" + true);
        System.out.println(Math.max(3, 7.5));
        System.out.println(Math.max(3, 7));
        System.out.println(Math.sqrt(2));
        System.out.println(Math.hypot(3, 4));
        System.out.println(Math.toDegrees(Math.PI));
        System.out.println(Math.atan2(1, 1));
        System.out.println(Math.signum(-2.5));
        System.out.println(Math.min(-0.0, 0.0));
        System.out.println(true ? 1 : 2.0);
        Integer boxed = 127;
        System.out.println(boxed + 1);
    }
}
/* EXPECT
-3
1
-3
-1
1
-4
-2147483648
-2
-2147479015
4294967294
1000000000000
3
-3
2147483647
0
-25536
-56
C
68
D
7
2
11
-4
15
2
11
-6
3
-2
2
-2147483648
4.0
2.5
0.3333333333333333
0.30000000000000004
1.0E7
1234567.0
0.001
1.0E-4
100.0
-0.0
Infinity
NaN
1.23456789E7
0.1
3.1415927
3.141592653589793
2147483647
-2147483648
1.7976931348623157E308
x12
3x
d1.0
ca
195
btrue
7.5
7
1.4142135623730951
5.0
180.0
0.7853981633974483
-1.0
-0.0
1.0
128
*/
