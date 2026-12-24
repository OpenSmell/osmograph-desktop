// Beer-Lambert validation tests.
//
// Validates the Beer-Lambert curve fitting module against known sensitivity
// data (HITRAN/NIST molar absorptivity values).
//
// Acceptance criterion: reproduce published calibration within stated tolerance.
//
// Run: npx tsx scripts/test-beer-lambert.ts

import { validateAllBeerLambert } from '../src/spectra/beer-lambert-validation';

let passed = 0;
let failed = 0;

function test(name: string, fn: () => void): void {
  try {
    fn();
    console.log(`  ✓ ${name}`);
    passed++;
  } catch (e) {
    console.log(`  ✗ ${name}`);
    console.log(`    ${e instanceof Error ? e.message : String(e)}`);
    failed++;
  }
}

async function main() {
  console.log('\n=== Beer-Lambert Validation Tests ===\n');

  const datasetHash = 'a'.repeat(64); // placeholder sha256

  const result = validateAllBeerLambert(datasetHash);

  console.log('\n--- Per-Analyte Results ---');
  for (const r of result.results) {
    const status = r.withinTolerance ? 'PASS' : 'FAIL';
    console.log(
      `  ${r.analyte}: ${r.measuredConcentration.toExponential(4)} mol/L ` +
      `(true: ${r.trueConcentration.toExponential(4)}, ` +
      `error: ${(r.relativeError * 100).toFixed(2)}%, ` +
      `tolerance: ${(r.tolerance * 100).toFixed(0)}%, ` +
      `R²: ${r.rSquared.toFixed(3)}) ${status}`
    );

    test(`${r.analyte} Beer-Lambert calibration within tolerance`, () => {
      if (!r.withinTolerance) {
        throw new Error(
          `Relative error ${(r.relativeError * 100).toFixed(2)}% exceeds tolerance ${(r.tolerance * 100).toFixed(0)}%`
        );
      }
      if (r.rSquared < 0.95) {
        throw new Error(`R² ${r.rSquared.toFixed(3)} below 0.95`);
      }
    });
  }

  console.log(`\n--- Overall: ${result.allPassed ? 'ALL PASSED' : 'SOME FAILED'} ---`);
  test('All analytes pass Beer-Lambert validation', () => {
    if (!result.allPassed) {
      throw new Error('Some analytes failed Beer-Lambert validation');
    }
  });

  console.log(`\n=== Results: ${passed} passed, ${failed} failed ===`);
  if (failed > 0) process.exit(1);
}

main().catch(e => {
  console.error('Test harness error:', e);
  process.exit(1);
});
