/** java.io on the robot's virtual file system (used by the system-ID logger). */
import { expect, test } from "bun:test";
import { runJava } from "./support/run-java.ts";

test("File, FileWriter, BufferedWriter and PrintWriter write the virtual file system", async () => {
  const host = await runJava("io.FileIo");
  expect(host.out).toEqual([
    "false",
    "true",
    "false",
    "/sdcard/FIRST/test/a.csv a.csv /sdcard/FIRST/test",
    "true",
    "IOException true",
    "/sdcard/FIRST/test/r.txt",
  ]);
  expect(host.files.files.get("/sdcard/FIRST/test/a.csv")).toBe("x,y\nA\n1,2\n");
  expect(host.files.files.get("/sdcard/FIRST/test/b.txt")).toBe("1.0\n2.50 7\ntrue");
  // file writes cost robot time
  expect(host.t).toBeGreaterThan(0);
});
