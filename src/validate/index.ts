// Validate module — split enforcement, baselines, metrics, manifests.
//
// Invariant 4: no random train/test splits across dependent samples.
// Split unit is session, batch, day, or subject — whichever is highest.
// Invariant 5: every reported number carries a reproducibility manifest.

import type { SplitUnit, ReproducibilityManifest } from '../invariant/spec';
import { assertSplitUnit, assertManifest, InvariantViolation } from '../invariant/spec';
import { sessionManager } from '../session/session';
import { channelRegistry } from '../channels/registry';

// ── Split rule ────────────────────────────────────────────────────────────

export interface SplitRule {
  unit: SplitUnit;
  rationale: string;
  // Groups derived from the data: each group is a set of sample indices that
  // must stay together (same session/batch/day/subject).
  groups: number[][];
}

export interface SplitValidation {
  valid: boolean;
  rule: SplitRule | null;
  reason: string | null;
}

/** Enforce the split rule. A random per-sample split on dependent data
 *  raises (Invariant 4). Returns the validated rule or throws. */
export function enforceSplitRule(unit: SplitUnit, rationale: string, nSamples: number, groupIds: number[]): SplitValidation {
  assertSplitUnit(unit, rationale);

  // Build groups: samples sharing the same group id must stay together.
  const groupToIndices = new Map<number, number[]>();
  groupIds.forEach((gid, idx) => {
    if (!groupToIndices.has(gid)) groupToIndices.set(gid, []);
    groupToIndices.get(gid)!.push(idx);
  });
  const groups = Array.from(groupToIndices.values());

  // A split with one group per sample is effectively random per-sample —
  // reject unless there's a strong rationale (still flagged).
  if (groups.length === nSamples && nSamples > 1) {
    throw new InvariantViolation(4, `Random per-sample split on ${nSamples} dependent samples. Split unit must be "${unit}" — samples from the same session/batch/day/subject stay together.`);
  }

  const rule: SplitRule = { unit, rationale, groups };
  return { valid: true, rule, reason: null };
}

// ── Metric + manifest ─────────────────────────────────────────────────────

export interface MetricResult {
  name: string;
  value: number;
  manifest: ReproducibilityManifest;
}

export function reportMetric(
  name: string,
  value: number,
  manifest: ReproducibilityManifest,
): MetricResult {
  assertManifest(manifest, name);
  if (!Number.isFinite(value)) {
    throw new Error(`Metric "${name}" is not a finite number.`);
  }
  return { name, value, manifest };
}

// ── Baseline model ────────────────────────────────────────────────────────

export interface BaselineModel {
  id: string;
  sessionId: string;
  channelIds: string[];
  createdAt: number;
  // Mean + covariance per channel, session-relative.
  means: number[];
  covariances: number[][];
  nSamples: number;
}

export function buildBaseline(
  sessionId: string,
  channelIds: string[],
  samples: number[][],   // rows = samples, columns = channels (session-relative)
): BaselineModel {
  const session = sessionManager.get(sessionId);
  if (!session) {
    throw new Error(`Session "${sessionId}" does not exist.`);
  }
  if (samples.length === 0) {
    throw new Error('Cannot build a baseline from zero samples.');
  }
  const nCh = channelIds.length;
  if (samples.some(s => s.length !== nCh)) {
    throw new Error('Every sample must have one value per channel in the session.');
  }

  const means = channelIds.map((_, ci) => {
    const col = samples.map(s => s[ci]);
    return col.reduce((a, b) => a + b, 0) / col.length;
  });

  // Covariance matrix (session-relative).
  const covariances: number[][] = channelIds.map((_, ci) => {
    return channelIds.map((_, cj) => {
      const a = samples.map(s => s[ci]);
      const b = samples.map(s => s[cj]);
      const ma = means[ci], mb = means[cj];
      const cov = a.reduce((s, v, i) => s + (v - ma) * (b[i] - mb), 0) / Math.max(1, a.length - 1);
      return cov;
    });
  });

  return {
    id: `baseline-${sessionId}-${Date.now()}`,
    sessionId,
    channelIds: [...channelIds],
    createdAt: Date.now(),
    means,
    covariances,
    nSamples: samples.length,
  };
}

// ── Drift detection ───────────────────────────────────────────────────────

export interface DriftReport {
  sessionId: string;
  baselineId: string;
  driftMagnitude: number;   // Mahalanobis distance from baseline
  driftingChannels: number[]; // channel indices
  degraded: boolean;
  manifest: ReproducibilityManifest;
}

export function detectDrift(
  sessionId: string,
  baseline: BaselineModel,
  recentSamples: number[][],
  manifest: ReproducibilityManifest,
): DriftReport {
  assertManifest(manifest, 'drift');
  const session = sessionManager.get(sessionId);
  if (!session) throw new Error(`Session "${sessionId}" does not exist.`);

  if (recentSamples.length === 0) {
    throw new Error('Cannot detect drift with zero recent samples.');
  }

  // Mean of recent samples.
  const nCh = baseline.means.length;
  const recentMean = session.channelIds.map((_, ci) => {
    const col = recentSamples.map(s => s[ci]);
    return col.reduce((a, b) => a + b, 0) / col.length;
  });

  // Mahalanobis distance from baseline (diagonal covariance approximation).
  let driftMagnitude = 0;
  const driftingChannels: number[] = [];
  for (let ci = 0; ci < nCh; ci++) {
    const cov = baseline.covariances[ci][ci];
    const std = Math.sqrt(Math.max(cov, 1e-12));
    const d = Math.abs(recentMean[ci] - baseline.means[ci]) / std;
    driftMagnitude = Math.max(driftMagnitude, d);
    if (d > 3) driftingChannels.push(ci);
  }

  return {
    sessionId,
    baselineId: baseline.id,
    driftMagnitude,
    driftingChannels,
    degraded: driftMagnitude > 3,
    manifest,
  };
}

// ── Honest degraded accuracy (Invariant: day-1 vs day-30) ─────────────────

export interface AccuracyReport {
  trainSession: string;
  testSession: string;
  trainAccuracy: number;
  testAccuracy: number;
  degraded: boolean;
  manifest: ReproducibilityManifest;
}

export function reportAccuracy(
  trainSession: string,
  testSession: string,
  trainAccuracy: number,
  testAccuracy: number,
  manifest: ReproducibilityManifest,
): AccuracyReport {
  assertManifest(manifest, 'accuracy');
  // Sessions are different units — a classifier trained on day 1 and tested
  // on day 30 must report honest degraded accuracy. We do not hide drift.
  const degraded = testAccuracy < trainAccuracy - 0.05;
  return { trainSession, testSession, trainAccuracy, testAccuracy, degraded, manifest };
}
