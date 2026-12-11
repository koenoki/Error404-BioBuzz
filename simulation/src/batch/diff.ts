/** Unified line diff (LCS), for showing a variant's changes against its base. */

type Op = { k: " " | "-" | "+"; line: string; a: number; b: number };

function ops(a: string[], b: string[]): Op[] {
  const n = a.length;
  const m = b.length;
  // LCS lengths from the end (files are a few hundred lines; O(n*m) is fine)
  const L: Uint32Array[] = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i]![j] = a[i] === b[j] ? L[i + 1]![j + 1]! + 1 : Math.max(L[i + 1]![j]!, L[i]![j + 1]!);
  const out: Op[] = [];
  let i = 0;
  let j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && a[i] === b[j]) out.push({ k: " ", line: a[i]!, a: i++, b: j++ });
    else if (i < n && (j === m || L[i + 1]![j]! >= L[i]![j + 1]!)) out.push({ k: "-", line: a[i]!, a: i++, b: j });
    else out.push({ k: "+", line: b[j]!, a: i, b: j++ });
  }
  return out;
}

/** Unified diff of two texts ("" if equal). */
export function unifiedDiff(aText: string, bText: string, aName = "a", bName = "b", context = 3): string {
  const a = aText.replace(/\r\n/g, "\n").split("\n");
  const b = bText.replace(/\r\n/g, "\n").split("\n");
  const o = ops(a, b);
  const changed = o.map((x) => x.k !== " ");
  if (!changed.some(Boolean)) return "";
  const lines = [`--- ${aName}`, `+++ ${bName}`];
  let i = 0;
  while (i < o.length) {
    if (!changed[i]) {
      i++;
      continue;
    }
    // a hunk: from `context` lines before this change to `context` lines after the last change
    // that is within 2*context of the previous one
    let start = Math.max(0, i - context);
    let end = i;
    while (end < o.length) {
      let next = end + 1;
      while (next < o.length && !changed[next]) next++;
      if (next < o.length && next - end <= 2 * context) end = next;
      else break;
    }
    end = Math.min(o.length - 1, end + context);
    const h = o.slice(start, end + 1);
    const aStart = h[0]!.a;
    const bStart = h[0]!.b;
    const aLen = h.filter((x) => x.k !== "+").length;
    const bLen = h.filter((x) => x.k !== "-").length;
    lines.push(`@@ -${aLen ? aStart + 1 : aStart},${aLen} +${bLen ? bStart + 1 : bStart},${bLen} @@`);
    for (const x of h) lines.push(x.k + x.line);
    i = end + 1;
    start = i;
  }
  return lines.join("\n") + "\n";
}

/** Changed-line count of a unified diff (added + removed). */
export function diffSize(diff: string): number {
  return diff.split("\n").filter((l) => (l.startsWith("+") || l.startsWith("-")) && !l.startsWith("+++") && !l.startsWith("---")).length;
}
