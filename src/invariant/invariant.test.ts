// Invariant integration tests
// Enforces all six invariants at the boundary between modules.
import { describe, it, expect } from 'vitest';
import type { ChannelSpecificity, ReproducibilityManifest, SplitUnit } from '../invariant/spec';
import {
  assertSpecificityClass,
  assertCompoundIdAllowed,
  assertSplitUnit,
  assertManifest,
  InvariantViolation,
  makeChannel,
} from '../invariant/spec';

function broad(): ChannelSpecificity {
  return { class: 'broad', targetSpecies: null, crossSensitivity: {} as never };
}

function selective(target: string): ChannelSpecificity {
  return { class: 'selective', targetSpecies: target, crossSensitivity: { H2: 0.1 } };
}

function specific(target: string): ChannelSpecificity {
  return { class: 'specific', targetSpecies: target, crossSensitivity: {} };
}

describe('Invariant 1 + 2: Specificity classes', () => {
  it('broad channel without target species is OK', () => {
    const spec = broad();
    expect(() => assertSpecificityClass(spec)).not.toThrow();
  });

  it('broad channel with target species raises Invariant 2', () => {
    const spec = { ...broad(), targetSpecies: 'CO2' } as ChannelSpecificity;
    expect(() => assertSpecificityClass(spec)).toThrow(InvariantViolation);
    expect(() => assertSpecificityClass(spec)).toThrow(/broad channel may not declare/);
  });

  it('specific channel without target species raises Invariant 1', () => {
    const spec = { ...specific(''), targetSpecies: '' } as ChannelSpecificity;
    expect(() => assertSpecificityClass(spec)).toThrow(InvariantViolation);
    expect(() => assertSpecificityClass(spec)).toThrow(/specific channel must declare/);
  });

  it('selective channel allows compound ID', () => {
    const spec = selective('CO');
    expect(() => assertCompoundIdAllowed(spec, 'identifyCompound')).not.toThrow();
  });

  it('broad channel compound ID raises Invariant 2', () => {
    const spec = broad();
    expect(() => assertCompoundIdAllowed(spec, 'identifyCompound')).toThrow(InvariantViolation);
    expect(() => assertCompoundIdAllowed(spec, 'identifyCompound')).toThrow(/compound identification/);
  });
});

describe('Invariant 4: Split unit enforcement', () => {
  it('valid split units are accepted', () => {
    for (const unit of ['session', 'batch', 'day', 'subject'] as const) {
      expect(() => assertSplitUnit(unit, 'This is a valid split rationale with enough words.')).not.toThrow();
    }
  });

  it('invalid split unit raises Invariant 4', () => {
    expect(() => assertSplitUnit('random' as SplitUnit, 'short')).toThrow(InvariantViolation);
  });

  it('short rationale raises Invariant 4', () => {
    expect(() => assertSplitUnit('session', 'short')).toThrow(InvariantViolation);
    expect(() => assertSplitUnit('session', 'short')).toThrow(/rationale/);
  });
});

describe('Invariant 5: Reproducibility manifest', () => {
  const validManifest: ReproducibilityManifest = {
    dataset: 'test-dataset',
    datasetHash: 'a'.repeat(64),
    splitRule: { unit: 'session', rationale: 'Valid split rationale for testing.' },
    baseline: { sessionId: 'session-1', establishedAt: Date.now() },
    metric: 'test-metric',
    config: { foo: 'bar' },
    generatedAt: Date.now(),
    generatedBy: 'test',
  };

  it('valid manifest passes', () => {
    expect(() => assertManifest(validManifest, 'test-metric')).not.toThrow();
  });

  it('missing manifest raises Invariant 5', () => {
    expect(() => assertManifest(null, 'test-metric')).toThrow(InvariantViolation);
    expect(() => assertManifest(null, 'test-metric')).toThrow(/No reproducibility manifest/);
  });

  it('short datasetHash raises Invariant 5', () => {
    const bad = { ...validManifest, datasetHash: 'short' } as any;
    expect(() => assertManifest(bad, 'test-metric')).toThrow(InvariantViolation);
    expect(() => assertManifest(bad, 'test-metric')).toThrow(/datasetHash/);
  });

  it('empty metric raises Invariant 5', () => {
    const bad = { ...validManifest, metric: '' } as any;
    expect(() => assertManifest(bad, 'test-metric')).toThrow(InvariantViolation);
    expect(() => assertManifest(bad, 'test-metric')).toThrow(/metric name/);
  });
});

describe('makeChannel helper', () => {
  it('creates a broad channel', () => {
    const ch = makeChannel({
      id: 'ch-1',
      name: 'MOX-1',
      model: 'MQ-135',
      interface: 'analog_5v',
      specificity: broad(),
      shape: 'scalar',
      axis: null,
      physicalModel: 'resistive',
      nuisance: [],
      lifecycle: {
        installTimestamp: Date.now(),
        lastCalibration: null,
        exposureHistory: [],
        driftState: 'stable',
        driftRatePerDay: null,
      },
    });
    expect(ch.id).toBe('ch-1');
    expect(ch.specificity.class).toBe('broad');
  });
});
