package io;

import com.qualcomm.robotcore.eventloop.opmode.LinearOpMode;
import java.io.BufferedWriter;
import java.io.File;
import java.io.FileWriter;
import java.io.IOException;
import java.io.PrintWriter;
import java.util.Locale;

public class FileIo extends LinearOpMode {
    @Override
    public void runOpMode() {
        File dir = new File("/sdcard/FIRST/test");
        System.out.println(dir.exists());
        System.out.println(dir.mkdirs());
        System.out.println(dir.mkdirs());
        File f = new File(dir, "a.csv");
        System.out.println(f.getPath() + " " + f.getName() + " " + f.getParent());
        try {
            FileWriter w = new FileWriter(f);
            w.write("x,y\n");
            w.write(65);
            w.write("\n");
            w.close();
            BufferedWriter b = new BufferedWriter(new FileWriter(f, true));
            b.write("1,2");
            b.newLine();
            b.close();
            PrintWriter p = new PrintWriter(new FileWriter(new File(dir, "b.txt")));
            p.println(1.0);
            p.printf(Locale.US, "%.2f %d%n", 2.5, 7);
            p.print(true);
            p.close();
        } catch (IOException e) {
            System.out.println("unexpected " + e.getMessage());
        }
        System.out.println(f.exists());
        try {
            new FileWriter("/sdcard/missing/dir/c.txt");
            System.out.println("no error");
        } catch (IOException e) {
            System.out.println("IOException " + (e.getMessage().indexOf("ENOENT") >= 0));
        }
        File rel = new File("FIRST/test/r.txt");
        System.out.println(rel.getAbsolutePath());
    }
}
