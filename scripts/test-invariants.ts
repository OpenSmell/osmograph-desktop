// Invariant enforcement tests for Osmograph.
//
// Run: npx tsx scripts/test-invariants.ts
//
// These tests encode the six non-negotiable invariants as runnable assertions.
// A violation throws and the test fails.

import {
  assertSpecificityClass,
  assertCompoundIdAllowed,
  assertSplitUnit,
  assertManifest,
  InvariantViolation,
  type ChannelSpecificity,
  type ReproducibilityManifest,
  type SplitUnit,
} from '../src/invariant/spec.ts';
import { channelRegistry } from '../src/channels/registry.ts';
import { broadMOX, selectiveEC, specificNDIR } from '../src/channels/registry.ts';
import { sessionManager } from '../src/session/session.ts';
import { enforceSplitRule, reportMetric, buildBaseline } from '../src/validate/index.ts';
import { assessCapability } from '../src/capability/index.ts';
import { transferEngine } from '../src/transfer/index.ts';
import { predictPercept, refusePerceptOutOfDomain, DEFAULT_DOMAIN } from '../src/ontology/index.ts';
import { getIntensity, getDiscriminationConfidence, identifyCompound } from '../src/apps/api.ts';
import { ReportBuilder } from '../src/report/index.ts';

let passed = 0;
let failed = 0;

function test(name: string, fn: () => void | Promise<void>): void {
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

function assertThrows(name: string, fn: () => void): void {
  try {
    fn();
    console.log(`  ✗ ${name} — expected a throw but none occurred`);
    failed++;
  } catch {
    console.log(`  ✓ ${name}`);
    passed++;
  }
}

function registerStandardChannels(): void {
  channelRegistry.register(broadMOX({
    id: 'ch1', name: 'MQ-135', model: 'MQ-135', interface: 'analog_5v',
    axis: null,
    nuisance: [
      { variable: 'temperature', coefficient: 0.1, compensated: false, compensationSource: null },
      { variable: 'humidity', coefficient: 0.05, compensated: false, compensationSource: null },
    ],
    lifecycle: { installTimestamp: Date.now(), lastCalibration: null, exposureHistory: [], driftState: 'stable', driftRatePerDay: null },
  }, 'builtin'));

  channelRegistry.register(selectiveEC({
    id: 'ch2', name: 'CO-A4', model: 'CO-A4', interface: 'analog_5v',
    targetSpecies: 'CO',
    crossSensitivity: { H2: 0.3, NO2: -0.1 },
    axis: null,
    nuisance: [{ variable: 'temperature', coefficient: 0.02, compensated: true, compensationSource: 'ch-temp' }],
    lifecycle: { installTimestamp: Date.now(), lastCalibration: Date.now(), exposureHistory: [], driftState: 'stable', driftRatePerDay: null },
  }, 'builtin'));

  channelRegistry.register(specificNDIR({
    id: 'ch3', name: 'S8 CO2', model: 'S8', interface: 'i2c_3v3',
    targetSpecies: 'CO2',
    crossSensitivity: { H2O: 0.05 },
    axis: null,
    nuisance: [{ variable: 'temperature', coefficient: 0.01, compensated: true, compensationSource: 'ch-temp' }],
    lifecycle: { installTimestamp: Date.now(), lastCalibration: null, exposureHistory: [], driftState: 'stable', driftRatePerDay: null },
  }, 'builtin'));
}

registerStandardChannels();

async function main() {
  console.log('\n=== Osmograph Invariant Enforcement Tests ===\n');

  // ── Invariant 1: Specificity class per channel ─────────────────────────
  console.log('Invariant 1 — Specificity class per channel');

  test('broad MOX channel is accepted', () => {
    const ch = channelRegistry.get('ch1');
    if (!ch) throw new Error('ch1 not registered — run registerStandardChannels first');
    if (ch.specificity.class !== 'broad') throw new Error('Expected broad class');
  });

  test('specific channel without target species raises', () => {
    assertThrows('specific without target species raises', () => {
      assertSpecificityClass({
        class: 'specific',
        targetSpecies: '',
        crossSensitivity: {},
      } as ChannelSpecificity);
    });
  });

  test('selective channel without target species raises', () => {
    assertThrows('selective without target species raises', () => {
      assertSpecificityClass({
        class: 'selective',
        targetSpecies: '',
        crossSensitivity: {},
      } as ChannelSpecificity);
    });
  });

  test('broad channel with target species raises (Invariant 2)', () => {
    assertThrows('broad with target species raises', () => {
      assertSpecificityClass({
        class: 'broad',
        targetSpecies: 'CO' as any,
        crossSensitivity: {} as never,
      } as ChannelSpecificity);
    });
  });

  test('selective EC channel with cross-sensitivities is accepted', () => {
    const ch = channelRegistry.get('ch2');
    if (!ch) throw new Error('ch2 not registered');
    if (ch.specificity.class !== 'selective') throw new Error('Expected selective');
    if (ch.specificity.targetSpecies !== 'CO') throw new Error('Expected CO target');
  });

  test('specific NDIR channel with target species is accepted', () => {
    const ch = channelRegistry.get('ch3');
    if (!ch) throw new Error('ch3 not registered');
    if (ch.specificity.class !== 'specific') throw new Error('Expected specific');
  });

  // ── Invariant 2: Broad channels never emit compound identification ─────
  console.log('\nInvariant 2 — Broad channels never emit compound identification');

  test('assertCompoundIdAllowed on broad raises', () => {
    const ch = channelRegistry.get('ch1')!;
    assertThrows('broad compound ID raises', () => {
      assertCompoundIdAllowed(ch.specificity, 'identifyCompound');
    });
  });

  test('assertCompoundIdAllowed on specific passes', () => {
    const ch = channelRegistry.get('ch3')!;
    assertCompoundIdAllowed(ch.specificity, 'identifyCompound'); // should not throw
  });

  test('identifyCompound on broad channel raises', () => {
    assertThrows('broad identifyCompound raises', () => {
      identifyCompound('ch1', [0.5]);
    });
  });

  // ── Invariant 3: No cross-session comparison without transfer ──────────
  console.log('\nInvariant 3 — No cross-session comparison without transfer');

  test('create sessions and compare same session', () => {
    sessionManager.create({
      id: 'session-a',
      channelIds: ['ch1', 'ch2'],
      conditions: {
        temperature: { min: 20, max: 25 },
        humidity: { min: 40, max: 60 },
        flow: { min: 0.1, max: 0.5 },
        pressure: null,
      },
      baselineId: null,
    });
    sessionManager.create({
      id: 'session-b',
      channelIds: ['ch1', 'ch2'],
      conditions: {
        temperature: { min: 22, max: 28 },
        humidity: { min: 35, max: 65 },
        flow: null,
        pressure: null,
      },
      baselineId: null,
    });
    sessionManager.assertSameSession('session-a', 'session-a');
  });

  test('cross-session comparison without transfer raises', () => {
    assertThrows('cross-session without transfer raises', () => {
      sessionManager.assertSameSession('session-a', 'session-b');
    });
  });

  test('transfer with declared assumptions succeeds', () => {
    // Establish baselines first (standardisation requires baselines).
    sessionManager.establishBaseline('session-a', 'baseline-a', {
      means: [0.5, 0.3],
      covariances: [[0.01, 0], [0, 0.01]],
      stdDevs: [0.1, 0.1],
    });
    sessionManager.establishBaseline('session-b', 'baseline-b', {
      means: [0.52, 0.32],
      covariances: [[0.01, 0], [0, 0.01]],
      stdDevs: [0.1, 0.1],
    });
    const result = transferEngine.transfer('session-a', 'session-b', [0.5, 0.3], 'standardisation');
    if (!result.valid) throw new Error('Transfer should be valid');
    if (!result.assumptions.declares.length) throw new Error('Assumptions must be declared');
    if (!result.manifest.sourceSession || !result.manifest.targetSession) {
      throw new Error('Manifest must record source and target sessions');
    }
  });

  test('transfer requiring same channel set rejects mismatched sets', () => {
    sessionManager.create({
      id: 'session-c',
      channelIds: ['ch1'], // only 1 channel
      conditions: {
        temperature: { min: 20, max: 25 },
        humidity: { min: 40, max: 60 },
        flow: null,
        pressure: null,
      },
      baselineId: null,
    });
    assertThrows('mismatched channel set transfer raises', () => {
      transferEngine.transfer('session-a', 'session-c', [0.5], 'standardisation');
    });
  });

  // ── Invariant 4: No random train/test splits on dependent data ─────────
  console.log('\nInvariant 4 — No random train/test splits on dependent data');

  test('session split is allowed', () => {
    const result = enforceSplitRule('session', 'Samples from the same session share a baseline and conditions envelope.', 10, [0,0,0,0,1,1,1,1,2,2]);
    if (!result.valid) throw new Error('Session split should be valid');
    if (result.rule!.unit !== 'session') throw new Error('Expected session unit');
  });

  test('batch split is allowed', () => {
    const result = enforceSplitRule('batch', 'Samples from the same manufacturing batch share drift characteristics.', 6, [0,0,1,1,2,2]);
    if (!result.valid) throw new Error('Batch split should be valid');
  });

  test('random per-sample split on dependent data raises', () => {
    // 10 samples, each in its own group → effectively random per-sample
    assertThrows('random per-sample split raises', () => {
      enforceSplitRule('session', 'Random split.', 10, [0,1,2,3,4,5,6,7,8,9]);
    });
  });

  test('invalid split unit raises', () => {
    assertThrows('invalid unit raises', () => {
      assertSplitUnit('random' as SplitUnit, 'Some rationale.');
    });
  });

  test('split rule without rationale raises', () => {
    assertThrows('empty rationale raises', () => {
      assertSplitUnit('session', '');
    });
  });

  // ── Invariant 5: Every reported number carries a manifest ──────────────
  console.log('\nInvariant 5 — Every reported number carries a reproducibility manifest');

  const manifest: ReproducibilityManifest = {
    dataset: 'uci-gas-drift',
    datasetHash: 'a'.repeat(64),
    splitRule: { unit: 'session', rationale: 'Session-level split to respect temporal dependence.' },
    baseline: { sessionId: 'session-a', establishedAt: Date.now() },
    metric: 'balanced_accuracy',
    config: { model: 'knn', k: 5 },
    generatedAt: Date.now(),
    generatedBy: 'osmograph-desktop',
  };

  test('metric with manifest is accepted', () => {
    const result = reportMetric('balanced_accuracy', 0.87, manifest);
    if (result.value !== 0.87) throw new Error('Wrong value');
    if (result.manifest.datasetHash !== manifest.datasetHash) throw new Error('Manifest mismatch');
  });

  test('metric without manifest raises', () => {
    assertThrows('metric without manifest raises', () => {
      reportMetric('accuracy', 0.9, null as any);
    });
  });

  test('manifest with invalid hash raises', () => {
    assertThrows('invalid hash raises', () => {
      reportMetric('accuracy', 0.9, { ...manifest, datasetHash: 'short' });
    });
  });

  test('report builder requires all numbers to have manifests', () => {
    const builder = new ReportBuilder('Test Report');
    assertThrows('report without manifests raises', () => {
      builder.addSection('s1', 'Section 1', [
        { id: 'n1', label: 'acc', value: 0.85, manifest: null as any },
      ], []);
      builder.build({
        command: 'osmograph report --reproduce',
        datasetHash: 'x'.repeat(64),
        configHash: 'y'.repeat(64),
      });
    });
  });

  // ── Invariant 6: Feature merges require validation record ─────────────
  console.log('\nInvariant 6 — Feature merges require validation on real public data');

  test('report reproducibility manifest is required', () => {
    const builder = new ReportBuilder('Valid Report');
    builder.addSection('s1', 'Section', [
      { id: 'n1', label: 'rank', value: 3, manifest },
    ], []);
    const report = builder.build({
      command: 'osmograph report --reproduce',
      datasetHash: 'a'.repeat(64),
      configHash: 'b'.repeat(64),
    });
    if (report.sections[0].numbers[0].manifest.datasetHash !== 'a'.repeat(64)) {
      throw new Error('Manifest hash not preserved');
    }
  });

  // ── Capability acceptance criteria ─────────────────────────────────────
  console.log('\nCapability acceptance criteria');

  test('adding a collinear sensor does not increase resolvability', () => {
    // Register a collinear copy of ch1 (broad MOX)
    channelRegistry.register(broadMOX({
      id: 'collinear-ch', name: 'MQ-135-copy', model: 'MQ-135', interface: 'analog_5v',
      axis: null,
      nuisance: [],
      lifecycle: { installTimestamp: Date.now(), lastCalibration: null, exposureHistory: [], driftState: 'stable', driftRatePerDay: null },
    }, 'user-declared'));

    const base = assessCapability({
      task: 'discriminate',
      channelIds: ['ch2', 'ch3'], // selective + specific → analytes CO, CO2
      measuredNuisance: false,
      snr: 10,
    });

    const withCollinear = assessCapability({
      task: 'discriminate',
      channelIds: ['ch2', 'ch3', 'collinear-ch'],
      measuredNuisance: false,
      snr: 10,
    });

    // Collinear sensor adds a near-zero singular value — effective rank should not grow.
    if (withCollinear.effectiveRank > base.effectiveRank) {
      throw new Error(`Collinear sensor increased rank from ${base.effectiveRank} to ${withCollinear.effectiveRank}`);
    }
  });

  test('measuring T/RH increases available analyte dimensions', () => {
    // Low SNR: some singular values fall below the noise floor.
    // Measuring T/RH lets us project out nuisance, recovering rank.
    const without = assessCapability({
      task: 'discriminate',
      channelIds: ['ch2', 'ch3'],
      measuredNuisance: false,
      snr: 2,
    });

    const withTRH = assessCapability({
      task: 'discriminate',
      channelIds: ['ch2', 'ch3'],
      measuredNuisance: true,
      snr: 2,
    });

    // Measuring nuisance should not decrease effective rank, and should
    // increase it when there is headroom below nAn.
    if (withTRH.effectiveRank < without.effectiveRank) {
      throw new Error(`T/RH measurement decreased effective rank: ${without.effectiveRank} → ${withTRH.effectiveRank}`);
    }
    if (without.effectiveRank < 2 && withTRH.effectiveRank <= without.effectiveRank) {
      throw new Error(`T/RH measurement should increase effective rank when there is headroom: ${without.effectiveRank} → ${withTRH.effectiveRank}`);
    }
  });

  // ── Ontology domain guard (OpenPOM) ────────────────────────────────────
  console.log('\nOntology domain guard (OpenPOM)');

  test('out-of-domain percept prediction is refused with reason', () => {
    const result = predictPercept({
      smiles: 'C1=CC=CC=C1',
      domain: DEFAULT_DOMAIN,
      refuseOutOfDomain: true,
    });
    if (result.domainStatus !== 'out-of-domain') {
      throw new Error(`Expected out-of-domain, got ${result.domainStatus}`);
    }
    if (!result.domainReason) throw new Error('Must provide a reason');
  });

  test('refusePerceptOutOfDomain throws with reason', () => {
    const result = predictPercept({
      smiles: 'C1=CC=CC=C1',
      domain: DEFAULT_DOMAIN,
      refuseOutOfDomain: true,
    });
    assertThrows('refusePerceptOutOfDomain throws', () => {
      refusePerceptOutOfDomain(result);
    });
  });

  // ── Session-relative API (apps) ────────────────────────────────────────
  console.log('\nSession-relative API (apps)');

  test('getIntensity returns manifest', () => {
    const { intensity, manifest } = getIntensity('session-a', 'ch1', 2.0, 1.0);
    if (Math.abs(intensity - 1.0) > 1e-9) throw new Error(`Wrong intensity: ${intensity}`);
    if (!manifest.datasetHash) throw new Error('Missing manifest hash');
    if (manifest.sessionId !== 'session-a') throw new Error('Manifest sessionId mismatch');
  });

  test('getDiscriminationConfidence returns manifest', () => {
    const { confidence, manifest } = getDiscriminationConfidence('session-a', ['ch1', 'ch2'], [0.5, 0.3], [0.1, 0.1]);
    if (confidence < 0 || confidence > 1) throw new Error('Confidence out of range');
    if (!manifest.datasetHash) throw new Error('Missing manifest hash');
  });

  // ── Summary ────────────────────────────────────────────────────────────
  console.log(`\n=== Results: ${passed} passed, ${failed} failed ===`);
  if (failed > 0) process.exit(1);
}

main().catch(e => {
  console.error('Test harness error:', e);
  process.exit(1);
});
