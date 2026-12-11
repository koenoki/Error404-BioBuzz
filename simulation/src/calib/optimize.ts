/**
 * Derivative-free minimisation (Nelder–Mead with adaptive coefficients, Gao & Han 2012) for the
 * system-identification fits: few parameters, an objective that is a full playback, and no
 * gradients. Bounds are enforced by clamping each trial point.
 */

export interface MinimizeOptions {
  /** Initial simplex step per coordinate. */
  step: number[];
  lower?: number[];
  upper?: number[];
  maxEvals?: number;
  /** Stop when the simplex's spread in f and in x both fall below these. */
  fTol?: number;
  xTol?: number;
}

export interface MinimizeResult {
  x: number[];
  f: number;
  evals: number;
  converged: boolean;
}

/**
 * Nelder–Mead, restarted from the best point with a fresh simplex until a restart no longer
 * improves (a simplex can collapse onto a bound or a ridge and stop short of the minimum).
 */
export function nelderMead(f: (x: number[]) => number, x0: number[], o: MinimizeOptions): MinimizeResult {
  const maxEvals = o.maxEvals ?? 200 * x0.length;
  let res = nelderMeadOnce(f, x0, { ...o, maxEvals });
  let evals = res.evals;
  for (let k = 0; k < 4 && evals < maxEvals; k++) {
    const next = nelderMeadOnce(f, res.x, { ...o, maxEvals: maxEvals - evals });
    evals += next.evals;
    const improved = next.f < res.f - Math.max(o.fTol ?? 1e-10, 1e-15) * (Math.abs(res.f) + 1e-30);
    if (next.f <= res.f) res = next;
    if (!improved) break;
  }
  return { ...res, evals };
}

function nelderMeadOnce(f: (x: number[]) => number, x0: number[], o: MinimizeOptions): MinimizeResult {
  const n = x0.length;
  const lo = o.lower ?? x0.map(() => -Infinity);
  const hi = o.upper ?? x0.map(() => Infinity);
  const clamp = (x: number[]) => x.map((v, i) => Math.max(lo[i]!, Math.min(hi[i]!, v)));
  const maxEvals = o.maxEvals ?? 200 * n;
  const fTol = o.fTol ?? 1e-10;
  const xTol = o.xTol ?? 1e-6;
  // adaptive coefficients for higher dimensions
  const alpha = 1;
  const beta = 1 + 2 / n;
  const gamma = 0.75 - 1 / (2 * n);
  const delta = 1 - 1 / n;
  let evals = 0;
  const F = (x: number[]) => {
    evals++;
    const v = f(x);
    return Number.isFinite(v) ? v : Number.MAX_VALUE;
  };
  let pts: { x: number[]; f: number }[] = [];
  const start = clamp(x0);
  pts.push({ x: start, f: F(start) });
  for (let i = 0; i < n; i++) {
    const x = [...start];
    x[i] = x[i]! + o.step[i]!;
    if (x[i]! > hi[i]!) x[i] = start[i]! - o.step[i]!;
    const c = clamp(x);
    pts.push({ x: c, f: F(c) });
  }
  let converged = false;
  while (evals < maxEvals) {
    pts.sort((a, b) => a.f - b.f);
    const best = pts[0]!;
    const worst = pts[n]!;
    const fSpread = Math.abs(worst.f - best.f);
    let xSpread = 0;
    for (const p of pts) for (let i = 0; i < n; i++) xSpread = Math.max(xSpread, Math.abs(p.x[i]! - best.x[i]!));
    if (fSpread <= fTol * (Math.abs(best.f) + 1e-30) || xSpread <= xTol) {
      converged = true;
      break;
    }
    const centroid = new Array(n).fill(0);
    for (let k = 0; k < n; k++) for (let i = 0; i < n; i++) centroid[i] += pts[k]!.x[i]! / n;
    const along = (c: number) => clamp(centroid.map((ci, i) => ci + c * (ci - worst.x[i]!)));
    const xr = along(alpha);
    const fr = F(xr);
    if (fr < best.f) {
      const xe = along(alpha * beta);
      const fe = F(xe);
      pts[n] = fe < fr ? { x: xe, f: fe } : { x: xr, f: fr };
      continue;
    }
    if (fr < pts[n - 1]!.f) {
      pts[n] = { x: xr, f: fr };
      continue;
    }
    // contraction (outside if the reflection improved on the worst point, else inside)
    const outside = fr < worst.f;
    const xc = along(outside ? alpha * gamma : -gamma);
    const fc = F(xc);
    if (fc < (outside ? fr : worst.f)) {
      pts[n] = { x: xc, f: fc };
      continue;
    }
    // shrink toward the best point
    pts = pts.map((p, k) => {
      if (k === 0) return p;
      const x = clamp(best.x.map((b, i) => b + delta * (p.x[i]! - b)));
      return { x, f: F(x) };
    });
  }
  pts.sort((a, b) => a.f - b.f);
  return { x: pts[0]!.x, f: pts[0]!.f, evals, converged };
}
