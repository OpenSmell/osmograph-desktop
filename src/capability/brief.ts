// Pure helpers behind the Array Stage evidence brief.
//
// The stage answers one product question: can an array make the distinction
// the person cares about, and if not, what is the next experiment? These
// helpers hold the arithmetic that does not need the UI or Tauri: replicate
// subsetting, the Wilson gate arithmetic, the minimum fixture that can pass
// the app's own separator gate, and the descriptive projection used to draw
// real recordings on one axis.

export interface ReplicateSet {
  channels: string[];
  rows: number[][];
  considered: number;
}

const Z95 = 1.96;

/** Wilson score 95% lower bound (same formula as Check in src/main.ts). */
export function wilsonLower95(correct: number, n: number): number {
  if (!Number.isFinite(correct) || !Number.isFinite(n) || n <= 0) return NaN;
  const p = Math.max(0, Math.min(1, correct / n));
  const denom = 1 + (Z95 * Z95) / n;
  const centre = p + (Z95 * Z95) / (2 * n);
  const margin = Z95 * Math.sqrt((p * (1 - p)) / n + (Z95 * Z95) / (4 * n * n));
  return Math.max(0, (centre - margin) / denom);
}

function choose2(n: number, k: number): number {
  if (k < 0 || k > n) return 0;
  let out = 1;
  for (let i = 1; i <= Math.min(k, n - k); i++) out = (out * (n - Math.min(k, n - k) + i)) / i;
  return Math.round(out);
}

/** The smallest per-class fixture that can pass the separator gate even with
 *  perfect held-out accuracy: Wilson 95% lower >= 0.55 and the permutation
 *  floor (1 / (arrangements + 1)) <= 0.05. The app's gate cannot be met with
 *  fewer; stating this is more useful than "collect more data". */
export function minimalGateFixture(): { perClass: number; total: number; lower: number; permutationFloor: number } {
  for (let per = 2; per <= 12; per++) {
    const total = per * 2;
    const lower = wilsonLower95(total, total);
    const arrangements = choose2(total, per);
    const floor = 1 / (arrangements + 1);
    if (lower >= 0.55 && floor <= 0.05) {
      return { perClass: per, total, lower, permutationFloor: floor };
    }
  }
  return { perClass: 12, total: 24, lower: wilsonLower95(24, 24), permutationFloor: 0 };
}

/** Extra held-out evaluations needed at the observed accuracy for the Wilson
 *  95% lower bound to reach the gate. Null when the observed accuracy itself
 *  is below the gate — more of the same evidence cannot clear it. */
export function trialsToReachLower(
  acc: number, n: number, gate = 0.55, maxExtra = 60,
): { extra: number; lower: number; total: number; correct: number } | null {
  if (!Number.isFinite(acc) || !Number.isFinite(n) || n <= 0) return null;
  if (acc < gate) return null;
  const correct0 = Math.round(acc * n);
  for (let extra = 0; extra <= maxExtra; extra++) {
    const total = n + extra;
    const correct = Math.min(total, correct0 + Math.round(acc * extra));
    const lower = wilsonLower95(correct, total);
    if (lower >= gate) return { extra, lower, total, correct };
  }
  return null;
}

/** Keep only the listed channel blocks from a replicate set, preserving row
 *  order and the per-channel feature layout. */
export function subsetReplicateSet(rep: ReplicateSet, keep: number[], blockSize: number): ReplicateSet {
  const channels: string[] = [];
  const rows: number[][] = rep.rows.map(() => []);
  for (const ci of keep) {
    channels.push(rep.channels[ci]);
    rep.rows.forEach((row, ri) => {
      const start = ci * blockSize;
      for (let f = 0; f < blockSize; f++) rows[ri].push(row[start + f] ?? NaN);
    });
  }
  return { channels, rows, considered: rep.considered };
}

export interface Projection {
  a: number[];
  b: number[];
  /** Human labels of the feature columns that carry the projection, e.g. "VOC settled". */
  used: string[];
}

function colMean(v: number[]): number {
  return v.reduce((s, x) => s + x, 0) / v.length;
}

function colVar(v: number[], mean: number): number {
  if (v.length < 2) return 0;
  return v.reduce((s, x) => s + (x - mean) * (x - mean), 0) / (v.length - 1);
}

/**
 * Descriptive 1-D projection of real recordings: a diagonal linear discriminant
 * over the selected channels' strongest feature columns. It exists to draw the
 * replicate overlap; it is not the verdict statistic (the verdict is the
 * leave-one-recording-out check in Check).
 */
export function projectReplicates(
  a: ReplicateSet,
  b: ReplicateSet,
  keep: number[],
  blockSize: number,
  featureNames: readonly string[],
): Projection {
  const coef: number[] = [];
  const mid: number[] = [];
  const colIdx: number[] = [];
  const used: string[] = [];

  for (const ci of keep) {
    let best: { absD: number; coef: number; mid: number; col: number; name: string } | null = null;
    for (let f = 0; f < blockSize; f++) {
      const col = ci * blockSize + f;
      const av = a.rows.map(r => r[col]).filter(Number.isFinite);
      const bv = b.rows.map(r => r[col]).filter(Number.isFinite);
      if (av.length < 2 || bv.length < 2) continue;
      const ma = colMean(av), mb = colMean(bv);
      const va = colVar(av, ma), vb = colVar(bv, mb);
      const pooled = Math.sqrt(
        ((av.length - 1) * va + (bv.length - 1) * vb) / (av.length + bv.length - 2),
      );
      const delta = mb - ma;
      const scale = Math.max(pooled, 1e-3);
      const absD = Math.min(8, Math.abs(delta) / scale);
      if (absD <= 0) continue;
      if (!best || absD > best.absD) {
        const coefRaw = delta / (scale * scale);
        best = {
          absD,
          coef: Math.max(-60, Math.min(60, coefRaw)),
          mid: (ma + mb) / 2,
          col,
          name: `${a.channels[ci] ?? `ch${ci}`} ${featureNames[f] ?? `f${f}`}`,
        };
      }
    }
    if (best) {
      coef.push(best.coef);
      mid.push(best.mid);
      colIdx.push(best.col);
      used.push(best.name);
    }
  }

  const score = (rows: number[][]): number[] => rows.map(row => {
    let s = 0;
    for (let k = 0; k < coef.length; k++) {
      const v = row[colIdx[k]];
      if (Number.isFinite(v)) s += coef[k] * (v - mid[k]);
    }
    return s;
  });

  return { a: score(a.rows), b: score(b.rows), used };
}
