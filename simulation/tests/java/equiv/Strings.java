package equiv;

import com.qualcomm.robotcore.eventloop.opmode.LinearOpMode;
import java.util.Locale;

/** String.format (Java's HALF_UP rounding), String methods, StringBuilder, parsing, print. */
public class Strings extends LinearOpMode {
    @Override
    public void runOpMode() {
        System.out.println(String.format("%.2f", 3.14159));
        System.out.println(String.format("%.2f", 1.005));
        System.out.println(String.format("%.2f", 0.125));
        System.out.println(String.format("%6.1f|", 2.25));
        System.out.println(String.format("%d items", 5));
        System.out.println(String.format("%5d|%-5d|", 42, 42));
        System.out.println(String.format("%05.1f", 3.14159));
        System.out.println(String.format("%s %s", "a", 1.5));
        System.out.println(String.format("%b %c %%", true, 'z'));
        System.out.println(String.format("%x %X %o", 255, 255, 8));
        System.out.println(String.format("%+.1f", 2.0));
        System.out.println(String.format("%,d", 1234567));
        System.out.println(String.format("%.3e", 12345.678));
        System.out.println(String.format("%8.3f|", -1.5));
        System.out.println(String.format("%s", 7));
        System.out.println(String.format("%.0f", 2.5));
        System.out.println(String.format("%-8s|%8s|", "ab", "cd"));
        String s = "Hello, World";
        System.out.println(s.length());
        System.out.println(s.substring(7));
        System.out.println(s.substring(0, 5));
        System.out.println(s.indexOf('o'));
        System.out.println(s.indexOf("World"));
        System.out.println(s.toUpperCase());
        System.out.println(s.charAt(1));
        System.out.println(s.contains("World"));
        System.out.println(s.equals("Hello, World"));
        System.out.println(s.startsWith("Hell") && s.endsWith("d"));
        System.out.println(s.replace('l', 'L'));
        System.out.println(s.split(", ")[1]);
        System.out.println("  pad ".trim() + "|");
        System.out.println(String.valueOf(3));
        System.out.println(String.valueOf(3.0));
        System.out.println(Integer.parseInt("-42") + 1);
        System.out.println(Double.parseDouble("2.5") * 2);
        System.out.println(Integer.toString(7) + Double.toString(7));
        System.out.println("abc".compareTo("abd"));
        System.out.println("".isEmpty());
        StringBuilder sb = new StringBuilder();
        sb.append("a").append(1).append(2.0).append('c').append(true);
        System.out.println(sb.toString());
        System.out.println(sb.length());
        System.out.print("no newline ");
        System.out.print(42);
        System.out.println();
        System.out.printf("%d-%d%n", 1, 2);
        String multi = "line1\nline2";
        System.out.println(multi);
        char[] chars = {'h', 'i'};
        System.out.println(chars.length);
        System.out.println(chars[0]);
        System.out.println(String.format(Locale.US, "%.1f|%d", 0.25, 3));
        System.out.printf(Locale.US, "%.2f%n", 1.5);
        StringBuilder nums = new StringBuilder();
        nums.append(-0.0).append(',').append(1e-5).append(',').append(1.0 / 3).append(',').append(Double.NaN).append(',').append(123456789.0);
        System.out.println(nums);
    }
}
/* EXPECT
3.14
1.01
0.13
   2.3|
5 items
   42|42   |
003.1
a 1.5
true z %
ff FF 10
+2.0
1,234,567
1.235e+04
  -1.500|
7
3
ab      |      cd|
12
World
Hello
4
7
HELLO, WORLD
e
true
true
true
HeLLo, WorLd
World
pad|
3
3.0
-41
5.0
77.0
-1
true
a12.0ctrue
10
no newline 42
1-2
line1
line2
2
h
0.3|3
1.50
-0.0,1.0E-5,0.3333333333333333,NaN,1.23456789E8
*/
