// Beer-Lambert NIR Round-Trip Validation Test
import { describe, it, expect } from 'vitest';
import {
  validateBeerLambertCurve,
  validateAllBeerLambert,
  MOLAR_ABSORPTIVITY_KNOWN,
} from '../spectra/beer-lambert-validation';
import { assertManifest, ReproducibilityManifest } from '../invariant/spec';

function makeManifest(analyte: string): ReproducibilityManifest {
  return {
    dataset: `beer-lambert-${analyte}`,
    datasetHash: 'a'.repeat(64),
    splitRule: { unit: 'session', rationale: 'Beer-Lambert NIR round-trip validation' },
    baseline: { sessionId: 'lab', establishedAt: Date.now() },
    metric: 'relative-error',
    config: { analyte, pathLengthCm: 10, concentrationMolPerL: 0.001 },
    generatedAt: Date.now(),
    generatedBy: 'osmograph-desktop-test',
  };
}

describe('Beer-Lambert NIR round-trip validation', () => {
  it('recovers known concentration within tolerance for all analytes', () => {
    const testCases = [
      { analyte: 'CO2', pathLengthCm: 10.0, conc: 0.001 },
      { analyte: 'CO', pathLengthCm: 5.0, conc: 0.0001 },
      { analyte: 'H2O', pathLengthCm: 5.0, conc: 0.01 },
      { analyte: 'CH4', pathLengthCm: 10.0, conc: 0.0004 },
      { analyte: 'NO2', pathLengthCm: 5.0, conc: 0.00001 },
    ];

    for (const tc of testCases) {
      const manifest = makeManifest(tc.analyte);
      const result = validateBeerLambertCurve(tc.analyte, tc.pathLengthCm, tc.conc, manifest);
      expect(() => assertManifest(result.manifest, 'beer-lambert-recovery')).not.toThrow();
      expect(result.withinTolerance).toBe(true);
      expect(result.relativeError).toBeLessThan(MOLAR_ABSORPTIVITY_KNOWN[tc.analyte].tolerance);
      expect(result.rSquared).toBeGreaterThan(0.9);
    }
  });

  it('validates all analytes at once and reports overall pass', () => {
    const outcome = validateAllBeerLambert('a'.repeat(64));
    expect(outcome.allPassed).toBe(true);
    expect(outcome.results.length).toBe(5);
    expect(outcome.results.every(r => r.withinTolerance)).toBe(true);
    expect(() => assertManifest(outcome.manifest, 'beer-lambert-validation')).not.toThrow();
    outcome.results.forEach(r => {
      expect(() => assertManifest(r.manifest, `beer-lambert-${r.analyte}`)).not.toThrow();
    });
  });

  it('rejects invalid manifest (Invariant 5 enforcement)', () => {
    const badManifest = { ...makeManifest('CO2'), datasetHash: 'short' } as any;
    expect(() => validateBeerLambertCurve('CO2', 10, 0.001, badManifest)).toThrow(/Invariant 5/);
  });

  it('rejects unknown analyte', () => {
    expect(() => validateBeerLambertCurve('UNKNOWN', 10, 0.001, makeManifest('UNKNOWN'))).toThrow(
      /No Beer-Lambert calibration data/,
    );
  });
});
