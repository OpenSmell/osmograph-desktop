import { describe, expect, it } from 'vitest';
import {
  minimalGateFixture,
  projectReplicates,
  subsetReplicateSet,
  trialsToReachLower,
  wilsonLower95,
} from './brief';
import { channelLooksLike, coverage, matchMarkers, MARKER_CLASSES } from './sensing';

describe('Array Stage brief arithmetic', () => {
  it('Wilson 95% lower matches the gate numbers used by Check', () => {
    expect(wilsonLower95(6, 6)).toBeCloseTo(0.61, 2);
    expect(wilsonLower95(4, 4)).toBeCloseTo(0.51, 2);
    expect(wilsonLower95(14, 20)).toBeCloseTo(0.48, 1);
    expect(Number.isNaN(wilsonLower95(0, 0))).toBe(true);
  });

  it('minimum fixture that can clear both the lower-bound and permutation gates is 3 per class', () => {
    const min = minimalGateFixture();
    expect(min.perClass).toBe(3);
    expect(min.total).toBe(6);
    expect(min.lower).toBeGreaterThanOrEqual(0.55);
    expect(min.permutationFloor).toBeLessThanOrEqual(0.05);
    // 2 per class cannot pass: its permutation floor is 1/7.
    expect(1 / 7).toBeGreaterThan(0.05);
  });

  it('projects extra trials only when the observed accuracy can reach the gate', () => {
    const add = trialsToReachLower(1, 6);
    expect(add).not.toBeNull();
    expect(add!.extra).toBe(0);
    expect(trialsToReachLower(0.4, 10)).toBeNull();
    const need = trialsToReachLower(0.7, 10);
    expect(need).not.toBeNull();
    expect(need!.lower).toBeGreaterThanOrEqual(0.55);
    expect(need!.extra).toBeGreaterThan(0);
  });

  it('subsets replicate rows by whole channel blocks', () => {
    const rep = {
      channels: ['A', 'B', 'C'],
      rows: [[1, 2, 3, 4, 5, 6], [7, 8, 9, 10, 11, 12]],
      considered: 4,
    };
    const out = subsetReplicateSet(rep, [0, 2], 2);
    expect(out.channels).toEqual(['A', 'C']);
    expect(out.rows).toEqual([[1, 2, 5, 6], [7, 8, 11, 12]]);
    const out2 = subsetReplicateSet(rep, [1], 2);
    expect(out2.channels).toEqual(['B']);
    expect(out2.rows).toEqual([[3, 4], [9, 10]]);
  });

  it('projects real replicate rows onto a single descriptive axis with a positive gap', () => {
    const a = {
      channels: ['X'],
      // block of 3 features; feature 0 carries the difference
      rows: [[0.1, 9, 9], [0.2, 9, 9], [0.0, 9, 9]],
      considered: 3,
    };
    const b = {
      channels: ['X'],
      rows: [[2.1, 9, 9], [2.2, 9, 9], [2.0, 9, 9]],
      considered: 3,
    };
    const p = projectReplicates(a, b, [0], 3, ['settled', 'peak', 'mean']);
    expect(p.a.length).toBe(3);
    expect(p.b.length).toBe(3);
    expect(Math.min(...p.b)).toBeGreaterThan(Math.max(...p.a));
    expect(p.used[0]).toContain('X settled');
  });
});

describe('open marker vocabulary', () => {
  it('does not confuse CO with CO2 and matches subscripts', () => {
    const r = matchMarkers('CO₂ and CO');
    expect(r.matched.map(m => m.id)).toEqual(['co2', 'co']);
    expect(r.unknown).toEqual([]);
  });

  it('leaves unknown chemistry unpacked rather than guessing', () => {
    const r = matchMarkers('trimethylamine, oxidized lipids');
    expect(r.matched.map(m => m.id)).toEqual(['nh3']);
    expect(r.unknown).toEqual(['oxidized lipids']);
  });

  it('flags coverage as a channel-name heuristic and lists gaps', () => {
    const markers = matchMarkers('CO2, NH3').matched;
    const cov = coverage(['CO2', 'VOC', 'Alcohol'], markers);
    expect(cov[0].coveredBy).toEqual(['CO2']);
    expect(cov[0].gap).toBe(false);
    expect(cov[1].gap).toBe(true);
    const nh3 = MARKER_CLASSES.find(m => m.id === 'nh3')!;
    expect(channelLooksLike('NH3-EC', nh3)).toBe(true);
    expect(channelLooksLike('CO', nh3)).toBe(false);
  });
});
