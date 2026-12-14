package equiv;

import com.qualcomm.robotcore.eventloop.opmode.LinearOpMode;

import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.Deque;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.NavigableMap;
import java.util.Objects;
import java.util.OptionalDouble;
import java.util.TreeMap;
import java.util.concurrent.TimeUnit;
import java.util.function.BiFunction;
import java.util.function.DoubleUnaryOperator;
import java.util.function.Function;
import java.util.function.Supplier;
import java.util.function.ToDoubleFunction;

/** Library classes and method references: TreeMap, ArrayDeque, Objects, TimeUnit, varargs arrays, Type::method, ::new. */
public class Library extends LinearOpMode {
    static class Point {
        final double x;
        final String name;

        Point() {
            this(0, "origin");
        }

        Point(double x, String name) {
            this.x = x;
            this.name = name;
        }

        double scaled(double k) {
            return x * k;
        }

        double scaled(Point other) {
            return x * other.x;
        }

        static Point of(double x) {
            return new Point(x, "p" + (int) x);
        }

        @Override
        public String toString() {
            return name + "(" + x + ")";
        }
    }

    static double sum(Double[] xs) {
        double s = 0;
        for (Double x : xs) s += x;
        return s;
    }

    static int count(Object... xs) {
        return xs.length;
    }

    static double total(double... xs) {
        double s = 0;
        for (double x : xs) s += x;
        return s;
    }

    /** Interpolating lookup table, as teams use for distance -> flywheel speed. */
    static class Lut extends TreeMap<Double, Double> {
        Lut() {
            super(Double::compareTo);
        }

        double at(double k) {
            Map.Entry<Double, Double> lo = floorEntry(k);
            Map.Entry<Double, Double> hi = ceilingEntry(k);
            if (lo == null) return hi.getValue();
            if (hi == null || lo.equals(hi)) return lo.getValue();
            return lo.getValue() + (hi.getValue() - lo.getValue()) * (k - lo.getKey()) / (hi.getKey() - lo.getKey());
        }
    }

    @Override
    public void runOpMode() {
        // varargs: an array passed directly is the varargs array
        double[] xs = {1, 2, 3.5};
        System.out.println(total(xs) + " " + total() + " " + total(4) + " " + count(new Object[]{"a", "b"}) + " " + count("a", "b", "c"));

        // TreeMap / NavigableMap
        NavigableMap<Double, String> m = new TreeMap<>();
        m.put(2.0, "b");
        m.put(0.5, "a");
        m.put(7.0, "c");
        System.out.println(m + " " + m.floorKey(2.0) + " " + m.lowerKey(2.0) + " " + m.ceilingEntry(2.5).getValue() + " " + m.higherEntry(7.0) + " " + m.firstKey() + " " + m.lastEntry());
        Lut lut = new Lut();
        lut.put(24.0, 1100.0);
        lut.put(48.0, 1300.0);
        lut.put(72.0, 1450.0);
        System.out.println(lut.at(36) + " " + lut.at(10) + " " + lut.at(80) + " " + lut.at(48) + " " + lut.size());

        // ArrayDeque
        Deque<String> q = new ArrayDeque<>(Arrays.asList("x", "y"));
        q.addFirst("w");
        q.add("z");
        System.out.println(q.peek() + " " + q.remove() + " " + q.pollLast() + " " + q.size() + " " + q);

        // HashMap.computeIfAbsent, Objects, Collections, List.equals
        Map<Integer, String> cache = new HashMap<>();
        System.out.println(cache.computeIfAbsent(3, k -> "v" + k) + " " + cache.computeIfAbsent(3, k -> "other") + " " + cache.size());
        System.out.println(Objects.equals(null, null) + " " + Objects.equals("a", null) + " " + Objects.isNull(null) + " " + Objects.requireNonNull("ok"));
        List<Integer> one = Collections.singletonList(5);
        List<Integer> l = new ArrayList<>();
        l.add(5);
        System.out.println(one.equals(l) + " " + l.equals(Arrays.asList(5, 6)) + " " + Arrays.equals(new int[]{1, 2}, new int[]{1, 2}));
        int[] src = {1, 2, 3, 4, 5};
        int[] dst = new int[7];
        System.arraycopy(src, 1, dst, 2, 3);
        System.arraycopy(src, 0, src, 1, 4);
        System.out.println(Arrays.toString(dst) + " " + Arrays.toString(src) + " " + Arrays.toString(Arrays.copyOf(xs, 5)) + " " + Arrays.toString(Arrays.copyOfRange(src, 3, 5)));

        // TimeUnit (truncating long conversions), OptionalDouble
        System.out.println(TimeUnit.MILLISECONDS.convert(2_999_999L, TimeUnit.NANOSECONDS) + " " + TimeUnit.SECONDS.toMillis(3) + " " + TimeUnit.MILLISECONDS.toSeconds(1999));
        OptionalDouble od = OptionalDouble.empty();
        System.out.println(od.isPresent() + " " + od.orElse(1.5) + " " + OptionalDouble.of(2).getAsDouble());

        // method references
        Function<Double, Point> make = Point::of;              // static
        BiFunction<Point, Double, Double> sc = Point::scaled;  // unbound instance, overload by type
        Supplier<Point> origin = Point::new;                   // constructor
        Point p = make.apply(3.0);
        DoubleUnaryOperator times = p::scaled;                 // bound instance
        ToDoubleFunction<Point> getX = q2 -> q2.x;
        System.out.println(p + " " + sc.apply(p, 2.0) + " " + origin.get() + " " + times.applyAsDouble(4) + " " + getX.applyAsDouble(p));
        List<String> names = new ArrayList<>(Arrays.asList("bb", "a", "ccc"));
        List<Integer> lens = new ArrayList<>();
        Function<String, Integer> len = String::length;
        for (String s : names) lens.add(len.apply(s));
        System.out.println(lens);
        // toArray(T[]) has the array's type (Pedro's ForesightTuner passes it to linearFit(Double[], ...))
        List<Double> ds = new ArrayList<>(Arrays.asList(1.5, 2.5));
        Double[] arr = ds.toArray(new Double[0]);
        System.out.println(sum(ds.toArray(new Double[0])) + " " + arr.length + " " + ds.toArray().length);
    }
}

/* EXPECT
6.5 0.0 4.0 2 3
{0.5=a, 2.0=b, 7.0=c} 2.0 0.5 c null 0.5 7.0=c
1200.0 1100.0 1450.0 1300.0 3
w w z 2 [x, y]
v3 v3 1
true false true ok
true false true
[0, 0, 2, 3, 4, 0, 0] [1, 1, 2, 3, 4] [1.0, 2.0, 3.5, 0.0, 0.0] [3, 4]
2 3000 1
false 1.5 2.0
p3(3.0) 6.0 origin(0.0) 12.0 3.0
[2, 1, 3]
4.0 2 2
*/
