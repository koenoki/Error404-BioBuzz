/** Seeded random numbers (mulberry32) so every run is reproducible from its seed. */
export class Rng {
  private s: number;
  constructor(seed: number) {
    this.s = seed >>> 0 || 0x9e3779b9;
  }
  next(): number {
    this.s = (this.s + 0x6d2b79f5) | 0;
    let t = this.s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  uniform(lo: number, hi: number): number {
    return lo + (hi - lo) * this.next();
  }
  gauss(): number {
    // Box-Muller
    let u = 0;
    while (u === 0) u = this.next();
    const v = this.next();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  }
  /** Independent child stream (so adding draws in one subsystem doesn't shift the others). */
  fork(tag: string): Rng {
    // FNV-1a of the tag, combined with the state through a full 32-bit avalanche (murmur3 fmix),
    // so no bit of the child seed simply copies a bit of the parent's (sequential seeds stay unrelated)
    let t = 0x811c9dc5;
    for (let i = 0; i < tag.length; i++) t = Math.imul(t ^ tag.charCodeAt(i), 16777619);
    let h = (this.s ^ Math.imul(t, 0x9e3779b1)) >>> 0;
    h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
    h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
    h ^= h >>> 16;
    return new Rng(h >>> 0);
  }
}
