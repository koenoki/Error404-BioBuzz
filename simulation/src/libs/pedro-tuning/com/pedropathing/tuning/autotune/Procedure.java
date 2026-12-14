package com.pedropathing.tuning.autotune;

import com.qualcomm.robotcore.eventloop.opmode.LinearOpMode;

/** Simulator stand-in: runs each step in the host OpMode, prints results. */
public abstract class Procedure {
    public enum Language { JAVA, KOTLIN }
    public LinearOpMode host;

    public Procedure(String name, String description) {}

    public abstract void run() throws InterruptedException;

    protected Inputs inputs(String title, String description) { return new Inputs(); }
    protected void awaitInputs(Inputs inputs) {}

    protected <T> T runOpMode(TuningOpMode<T> op) throws InterruptedException {
        op.hardwareMap = host.hardwareMap;
        op.telemetry = host.telemetry;
        T r = op.runTuningOpMode();
        System.out.println("STEP " + op.title + " = " + r);
        return r;
    }

    protected void result(String name, Object value) {
        System.out.println("RESULT " + name + " = " + value);
    }

    protected void code(Language language, String code) {
        System.out.println("CODE\n" + code);
    }
}
