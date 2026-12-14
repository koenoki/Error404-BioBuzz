package com.pedropathing.tuning.autotune;

import com.qualcomm.robotcore.eventloop.opmode.LinearOpMode;

/** Simulator stand-in for Pedro's tuning library: a tuning step run inside one OpMode. */
public abstract class TuningOpMode<T> extends LinearOpMode {
    public final String title;

    public TuningOpMode(String title, String description, boolean manual) {
        this.title = title;
    }

    protected abstract T runTuningOpMode() throws InterruptedException;

    @Override
    public void runOpMode() throws InterruptedException {
        runTuningOpMode();
    }
}
