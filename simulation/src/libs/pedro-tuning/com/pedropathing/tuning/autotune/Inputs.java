package com.pedropathing.tuning.autotune;

/** Simulator stand-in: every input takes its default. */
public class Inputs {
    public static class Field<T> {
        T value;
        public Field<T> withDefault(T v) { value = v; return this; }
        public T get() { return value; }
    }
    public Field<String> s(String name) { return new Field<String>(); }
    public Field<Double> d(String name) { return new Field<Double>(); }
    public <E extends Enum<E>> Field<E> e(String name, Class<E> type) { return new Field<E>(); }
}
