// Osmograph invariants — encoded as types and guards, not documentation.
//
// These six rules are the product. Every module that reports a number or
// touches a channel must pass through them. A violation raises at runtime
// and fails the test suite.

// ── 1. Specificity class ──────────────────────────────────────────────────

export type SpecificityClass = 'broad' | 'selective' | 'specific';

// A broad channel (MOX, polymer, MEMS index) responds to many things at once.
// It may never emit compound identification — only change, magnitude, and
// closed-set discrimination.
export interface BroadChannel {
  class: 'broad';
  // No target species. Declaring one is a type error guarded at runtime.
  targetSpecies: null;
  // Declared cross-sensitivities (empty for broad by definition — it responds
  // to everything non-selectively, so there is no meaningful vector).
  crossSensitivity: never;
}

// A selective channel (electrochemical) responds primarily to one target but
// has declared cross-sensitivities to interferents.
export interface SelectiveChannel {
  class: 'selective';
  targetSpecies: string;
  // Cross-sensitivity vector: interferent -> response factor (0 = none, 1 = full).
  crossSensitivity: Record<string, number>;
}

// A specific channel (NDIR, photoacoustic, IR band) responds to one target
// with high selectivity. Cross-sensitivities are declared but expected near-zero.
export interface SpecificChannel {
  class: 'specific';
  targetSpecies: string;
  crossSensitivity: Record<string, number>;
}

export type ChannelSpecificity = BroadChannel | SelectiveChannel | SpecificChannel;

// ── 2. Response shape ─────────────────────────────────────────────────────

export type ResponseShape = 'scalar' | 'curve';

// A curve is a response over an independent axis: heater temperature,
// wavelength, or time. Curves are first-class — temperature-modulated MOX and
// IR bands are the same object.
export interface CurveAxis {
  kind: 'heaterTemperature' | 'wavelength' | 'time';
  unit: '°C' | 'nm' | 's';
  label: string;
  // Calibrated sample points. Must be non-empty for curve channels.
  points: number[];
}

// ── 3. Physical model ─────────────────────────────────────────────────────

export type PhysicalModel =
  | 'resistive'   // Rs / R0 resistance ratio (MOX, polymer)
  | 'amperometric' // current vs concentration (EC, galvanic)
  | 'beerLambert'  // absorbance vs path length × concentration (NDIR, PAS, IR)
  | 'frequency'    // resonant frequency shift (QCM, SAW, cantilever)
  | 'potentiometric' // voltage vs activity (pH ISFET, solid electrolyte)
  | 'index'        // vendor index output (MEMS)
  | 'other';

// ── 4. Nuisance coupling ──────────────────────────────────────────────────

export type NuisanceVariable = 'temperature' | 'humidity' | 'flow' | 'pressure' | 'heaterAging' | 'coatingLoad';

export interface NuisanceCoupling {
  variable: NuisanceVariable;
  // Sensitivity coefficient: change in response per unit of nuisance.
  coefficient: number;
  // Whether the channel is actively compensated for this nuisance.
  compensated: boolean;
  // Compensation source (channel id of a T/RH/flow sensor, or null).
  compensationSource: string | null;
}

// ── 5. Channel lifecycle ──────────────────────────────────────────────────

export type DriftState = 'stable' | 'drifting' | 'degraded' | 'fault';

export interface ChannelLifecycle {
  installTimestamp: number | null;   // epoch ms; null = unknown
  lastCalibration: number | null;    // epoch ms
  exposureHistory: Array<{ at: number; durationS: number; target?: string; conc?: number }>;
  driftState: DriftState;
  driftRatePerDay: number | null;    // % change per day, null = unmeasured
}

// ── 6. The channel itself (a response source, not a sensor) ───────────────

export interface Channel {
  id: string;                        // stable channel id (never reused across swaps)
  name: string;
  model: string | null;              // vendor/model string
  interface: 'analog_5v' | 'i2c_3v3' | 'frequency' | 'onewire_id' | 'serial' | 'sdic12';
  specificity: ChannelSpecificity;
  shape: ResponseShape;
  axis: CurveAxis | null;            // required when shape === 'curve'
  physicalModel: PhysicalModel;
  nuisance: NuisanceCoupling[];      // declared couplings
  lifecycle: ChannelLifecycle;
}

/** Derived: is this channel allowed to emit compound IDs?
 *  Broad channels: never (Invariant 2). Specific/selective: yes. */
export function channelAllowsCompoundId(channel: Channel): boolean {
  return channel.specificity.class !== 'broad';
}

// ── 7. Session (unit of validity) ─────────────────────────────────────────

export type SplitUnit = 'session' | 'batch' | 'day' | 'subject';

export interface ConditionsEnvelope {
  temperature: { min: number; max: number };   // °C
  humidity: { min: number; max: number };      // %RH
  flow: { min: number; max: number } | null;    // flow state, if measured
  pressure: number | null;                      // hPa, if measured
}

export interface Session {
  id: string;
  // One baseline per session. Frozen at baseline establishment.
  baselineId: string | null;
  // One channel set per session. Changing channels starts a new session.
  channelIds: string[];
  // One conditions envelope per session.
  conditions: ConditionsEnvelope;
  createdAt: number;
  // Readings are session-relative by default. Cross-session access requires
  // an explicit transfer step (module `transfer`).
  sessionRelative: true;
}

// ── 8. Reproducibility manifest (invariant 5) ─────────────────────────────

export interface ReproducibilityManifest {
  dataset: string;          // dataset id or path
  datasetHash: string;      // sha256 of the dataset bytes used
  splitRule: {
    unit: SplitUnit;
    // e.g. "session" / "batch" / "day" / "subject" — highest wins.
    rationale: string;
  };
  baseline: {
    sessionId: string;
    establishedAt: number;
  };
  metric: string;           // e.g. "balanced_accuracy", "auc_roc", "effective_rank"
  config: Record<string, unknown>;  // full config that produced the number
  generatedAt: number;
  generatedBy: string;      // version of Osmograph that produced it
}

// ── 9. Guards ─────────────────────────────────────────────────────────────

export class InvariantViolation extends Error {
  constructor(public invariant: number, message: string) {
    super(`Invariant ${invariant}: ${message}`);
    this.name = 'InvariantViolation';
  }
}

/** Invariant 1 + 2: a broad channel may never be declared `specific` or
 *  declare a target species. Declaring a MOX channel as `specific` raises. */
export function assertSpecificityClass(specificity: ChannelSpecificity): void {
  if (specificity.class === 'specific' && (!specificity.targetSpecies || specificity.targetSpecies.length === 0)) {
    throw new InvariantViolation(1, `A specific channel must declare a non-empty target species.`);
  }
  if (specificity.class === 'selective' && (!specificity.targetSpecies || specificity.targetSpecies.length === 0)) {
    throw new InvariantViolation(1, `A selective channel must declare a target species.`);
  }
  if (specificity.class === 'broad' && specificity.targetSpecies !== null) {
    throw new InvariantViolation(2, `A broad channel may not declare a target species. Broad channels emit change, magnitude, and closed-set discrimination only — never compound identification.`);
  }
}

/** Invariant 2: only specific/selective channels may emit compound IDs. */
export function assertCompoundIdAllowed(specificity: ChannelSpecificity, operation: string): void {
  if (specificity.class === 'broad') {
    throw new InvariantViolation(2, `${operation} is compound identification. Broad channels (${specificity.class}) may never emit compound identification — only change, magnitude, and closed-set discrimination.`);
  }
}

/** Invariant 4: the split unit must be session/batch/day/subject — never
 *  random per-sample on dependent data. */
export function assertSplitUnit(unit: SplitUnit, rationale: string): void {
  const allowed: SplitUnit[] = ['session', 'batch', 'day', 'subject'];
  if (!allowed.includes(unit)) {
    throw new InvariantViolation(4, `Invalid split unit "${unit}". Split unit must be one of: ${allowed.join(', ')}.`);
  }
  if (!rationale || rationale.trim().length < 10) {
    throw new InvariantViolation(4, `Split rule requires a rationale explaining why "${unit}" is the highest dependent unit.`);
  }
}

/** Invariant 5: every reported number must carry a manifest. */
export function assertManifest(manifest: ReproducibilityManifest | null, metricName: string): void {
  if (!manifest) {
    throw new InvariantViolation(5, `No reproducibility manifest attached to "${metricName}". No accuracy number without a split rule, no number without a manifest.`);
  }
  if (!manifest.datasetHash || manifest.datasetHash.length !== 64) {
    throw new InvariantViolation(5, `Manifest for "${metricName}" has an invalid datasetHash (expected 64-char sha256).`);
  }
  if (!manifest.metric || manifest.metric.trim().length === 0) {
    throw new InvariantViolation(5, `Manifest for "${metricName}" is missing the metric name.`);
  }
}

// ── Helper: build a channel from a declaration ────────────────────────────

export function makeChannel(opts: {
  id: string;
  name: string;
  model: string | null;
  interface: Channel['interface'];
  specificity: ChannelSpecificity;
  shape: ResponseShape;
  axis: CurveAxis | null;
  physicalModel: PhysicalModel;
  nuisance: NuisanceCoupling[];
  lifecycle: ChannelLifecycle;
}): Channel {
  assertSpecificityClass(opts.specificity);
  if (opts.shape === 'curve' && (!opts.axis || opts.axis.points.length === 0)) {
    throw new InvariantViolation(1, `Curve channel "${opts.id}" must declare a non-empty axis.`);
  }
  if (opts.shape === 'scalar' && opts.axis !== null) {
    throw new InvariantViolation(1, `Scalar channel "${opts.id}" must not declare a curve axis.`);
  }
  return {
    id: opts.id,
    name: opts.name,
    model: opts.model,
    interface: opts.interface,
    specificity: opts.specificity,
    shape: opts.shape,
    axis: opts.axis,
    physicalModel: opts.physicalModel,
    nuisance: opts.nuisance,
    lifecycle: opts.lifecycle,
  };
}
