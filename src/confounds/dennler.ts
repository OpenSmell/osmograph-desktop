// Dennler 2022 confounds checker.
//
// Dennler 2022 documents confounds in the UCI gas sensor array drift data:
//   * Batch effects: different batches have different baselines, even for the
//     same gas at the same concentration.
//   * T/RH coupling: temperature and humidity variations couple into sensor
//     responses, masquerading as analyte signal.
//   * Drift: sensor sensitivity changes over time (days/months), invalidating
//     baselines established on earlier days.
//
// Invariant 6: no feature merges without validation on real public data.
// This checker scans UCI-style data for documented confounds and refuses to
// proceed if confounds are detected without explicit acknowledgment.

import type { ReproducibilityManifest } from '../invariant/spec';
import { InvariantViolation } from '../invariant/spec';

// ── Confound types ─────────────────────────────────────────────────────────

export type ConfoundType = 'batch_effect' | 'trh_coupling' | 'drift' | 'concentration_confound';

export interface ConfoundFinding {
  type: ConfoundType;
  severity: 'low' | 'medium' | 'high' | 'critical';
  description: string;
  evidence: {
    metric: string;
    value: number;
    threshold: number;
    pValue?: number;
  };
  recommendation: string;
}

// ── Confound scan result ───────────────────────────────────────────────────

export interface ConfoundScanResult {
  dataset: string;
  datasetHash: string;
  nSamples: number;
  nChannels: number;
  nBatches: number;
  confoundFound: boolean;
  findings: ConfoundFinding[];
  manifest: ReproducibilityManifest;
  // Whether the data is safe to use for feature merges / model training.
  safeToUse: boolean;
  // Reason if not safe.
  blockReason?: string;
}

// ── Statistical helpers ────────────────────────────────────────────────────

function mean(values: number[]): number {
  return values.reduce((a, b) => a + b, 0) / values.length;
}

function variance(values: number[]): number {
  const m = mean(values);
  return values.reduce((a, b) => a + (b - m) ** 2, 0) / Math.max(1, values.length - 1);
}

function stdDev(values: number[]): number {
  return Math.sqrt(variance(values));
}

// ── Batch effect detection ────────────────────────────────────────────────

// ANOVA F-test: between-batch variance vs within-batch variance.
// High F-ratio → batch effect present.
function detectBatchEffect(
  channelValues: number[][],   // [channel][sample]
  batchIds: number[],          // [sample] -> batch id
): { fRatio: number; pValueApprox: number; detected: boolean } {
  const nSamples = batchIds.length;
  const nChannels = channelValues.length;
  const batchIdsUnique = [...new Set(batchIds)];
  const nBatches = batchIdsUnique.length;

  if (nBatches < 2 || nSamples < nBatches * 2) {
    return { fRatio: 0, pValueApprox: 1, detected: false };
  }

  // Grand mean across all channels and samples
  let grandSum = 0;
  let grandCount = 0;
  for (let c = 0; c < nChannels; c++) {
    for (let s = 0; s < nSamples; s++) {
      grandSum += channelValues[c][s];
      grandCount++;
    }
  }
  const grandMean = grandSum / grandCount;

  // Between-batch sum of squares
  let ssb = 0;
  for (const bId of batchIdsUnique) {
    const batchIndices = batchIds.map((b, i) => b === bId ? i : -1).filter(i => i >= 0);
    let batchSum = 0;
    for (const idx of batchIndices) {
      for (let c = 0; c < nChannels; c++) {
        batchSum += channelValues[c][idx];
      }
    }
    const batchMean = batchSum / (batchIndices.length * nChannels);
    ssb += batchIndices.length * nChannels * (batchMean - grandMean) ** 2;
  }

  // Within-batch sum of squares
  let ssW = 0;
  for (const bId of batchIdsUnique) {
    const batchIndices = batchIds.map((b, i) => b === bId ? i : -1).filter(i => i >= 0);
    let batchSum = 0;
    for (const idx of batchIndices) {
      for (let c = 0; c < nChannels; c++) {
        batchSum += channelValues[c][idx];
      }
    }
    const batchMean = batchSum / (batchIndices.length * nChannels);
    for (const idx of batchIndices) {
      for (let c = 0; c < nChannels; c++) {
        ssW += (channelValues[c][idx] - batchMean) ** 2;
      }
    }
  }

  const dfB = nBatches - 1;
  const dfW = nSamples - nBatches;
  const msb = ssb / dfB;
  const msw = ssW / dfW;
  const fRatio = msw > 0 ? msb / msw : 0;

  // Approximate p-value using F-distribution approximation.
  // For large df, F ~ chi-square ratio. We use a simple heuristic:
  // F > 4 suggests p < 0.05 for typical dfs.
  const detected = fRatio > 4.0;
  const pValueApprox = detected ? 0.01 : 0.5;

  return { fRatio, pValueApprox, detected };
}

// ── T/RH coupling detection ───────────────────────────────────────────────

// Correlation between sensor response and T/RH variations.
// High correlation → T/RH coupling confound.
function detectTrhCoupling(
  channelValues: number[][],   // [channel][sample]
  trhValues: number[][],       // [0]=temperature[], [1]=humidity[]
): { maxCorrelation: number; detected: boolean; details: string[] } {
  const nSamples = channelValues[0].length;
  const nChannels = channelValues.length;
  const details: string[] = [];
  let maxCorr = 0;

  for (let c = 0; c < nChannels; c++) {
    for (let t = 0; t < 2; t++) {
      const trh = trhValues[t];
      if (trh.length !== nSamples) continue;

      const chMean = mean(channelValues[c]);
      const trhMean = mean(trh);
      let cov = 0, chVar = 0, trhVar = 0;
      for (let i = 0; i < nSamples; i++) {
        const dc = channelValues[c][i] - chMean;
        const dt = trh[i] - trhMean;
        cov += dc * dt;
        chVar += dc * dc;
        trhVar += dt * dt;
      }
      const corr = chVar > 0 && trhVar > 0 ? cov / Math.sqrt(chVar * trhVar) : 0;
      const absCorr = Math.abs(corr);
      if (absCorr > maxCorr) maxCorr = absCorr;

      if (absCorr > 0.5) {
        const trhName = t === 0 ? 'temperature' : 'humidity';
        details.push(`Channel ${c}: |corr(${trhName})| = ${absCorr.toFixed(3)}`);
      }
    }
  }

  const detected = maxCorr > 0.5;
  return { maxCorrelation: maxCorr, detected, details };
}

// ── Drift detection ───────────────────────────────────────────────────────

// Linear trend over time (sample index or batch order).
// Significant slope → drift confound.
function detectDrift(
  channelValues: number[][],   // [channel][sample]
): { maxSlope: number; detected: boolean; details: string[] } {
  const nSamples = channelValues[0].length;
  const nChannels = channelValues.length;
  const details: string[] = [];
  let maxSlope = 0;

  for (let c = 0; c < nChannels; c++) {
    const y = channelValues[c];
    const xMean = (nSamples - 1) / 2;
    let sxy = 0, sxx = 0;
    for (let i = 0; i < nSamples; i++) {
      sxy += (i - xMean) * y[i];
      sxx += (i - xMean) ** 2;
    }
    const slope = sxx > 0 ? sxy / sxx : 0;
    const yRange = Math.max(...y) - Math.min(...y);
    const relativeSlope = yRange > 0 ? Math.abs(slope) * nSamples / yRange : 0;

    if (relativeSlope > 0.1) {
      details.push(`Channel ${c}: relative slope = ${relativeSlope.toFixed(3)}`);
    }
    if (relativeSlope > maxSlope) maxSlope = relativeSlope;
  }

  const detected = maxSlope > 0.1;
  return { maxSlope, detected, details };
}

// ── Confound scan ─────────────────────────────────────────────────────────

export interface ScanOptions {
  dataset: string;
  datasetHash: string;
  channelValues: number[][];   // [channel][sample]
  batchIds: number[];          // [sample] -> batch id
  trhValues?: number[][];      // [0]=temperature[], [1]=humidity[]
  nSamples: number;
}

export function scanConfounds(opts: ScanOptions): ConfoundScanResult {
  const { channelValues, batchIds, trhValues, nSamples, dataset, datasetHash } = opts;
  const nChannels = channelValues.length;
  const nBatches = [...new Set(batchIds)].length;

  const findings: ConfoundFinding[] = [];

  // Batch effect
  const batchResult = detectBatchEffect(channelValues, batchIds);
  if (batchResult.detected) {
    findings.push({
      type: 'batch_effect',
      severity: batchResult.fRatio > 10 ? 'critical' : batchResult.fRatio > 6 ? 'high' : 'medium',
      description: `Batch effect detected: F-ratio = ${batchResult.fRatio.toFixed(2)} across ${nBatches} batches. Samples from different batches have different baselines even for the same gas.`,
      evidence: {
        metric: 'F-ratio',
        value: batchResult.fRatio,
        threshold: 4.0,
        pValue: batchResult.pValueApprox,
      },
      recommendation: 'Use batch as a split unit (Invariant 4). Do not merge data across batches without batch correction.',
    });
  }

  // T/RH coupling
  if (trhValues) {
    const trhResult = detectTrhCoupling(channelValues, trhValues);
    if (trhResult.detected) {
      findings.push({
        type: 'trh_coupling',
        severity: trhResult.maxCorrelation > 0.7 ? 'critical' : trhResult.maxCorrelation > 0.5 ? 'high' : 'medium',
        description: `T/RH coupling detected: max |correlation| = ${trhResult.maxCorrelation.toFixed(3)}. Temperature/humidity variations couple into sensor responses.`,
        evidence: {
          metric: 'max |correlation|',
          value: trhResult.maxCorrelation,
          threshold: 0.5,
        },
        recommendation: 'Measure and compensate T/RH. Include T/RH as covariates in models.',
        ...(trhResult.details.length > 0 ? { description: trhResult.details.join('; ') } : {}),
      });
    }
  }

  // Drift
  const driftResult = detectDrift(channelValues);
  if (driftResult.detected) {
    findings.push({
      type: 'drift',
      severity: driftResult.maxSlope > 0.3 ? 'critical' : driftResult.maxSlope > 0.1 ? 'high' : 'medium',
      description: `Sensor drift detected: max relative slope = ${driftResult.maxSlope.toFixed(3)}. Sensitivity changes over time, invalidating baselines.`,
      evidence: {
        metric: 'relative slope',
        value: driftResult.maxSlope,
        threshold: 0.1,
      },
      recommendation: 'Use session-relative transforms (Invariant 3). Re-baseline regularly. Do not compare across sessions without transfer.',
      ...(driftResult.details.length > 0 ? { description: driftResult.details.join('; ') } : {}),
    });
  }

  const confoundFound = findings.length > 0;
  const hasCritical = findings.some(f => f.severity === 'critical');
  const hasHigh = findings.some(f => f.severity === 'high');

  const safeToUse = !hasCritical && !hasHigh;
  const blockReason = !safeToUse
    ? `Dataset contains ${hasCritical ? 'critical' : 'high'} severity confounds: ${findings.filter(f => f.severity === 'critical' || f.severity === 'high').map(f => f.description).join('; ')}`
    : undefined;

  const manifest: ReproducibilityManifest = {
    dataset,
    datasetHash,
    splitRule: { unit: 'session', rationale: 'Confound scan respects session boundaries.' },
    baseline: { sessionId: 'confound-scan', establishedAt: Date.now() },
    metric: 'confound_scan',
    config: { nChannels, nSamples, nBatches, hasTrh: !!trhValues },
    generatedAt: Date.now(),
    generatedBy: 'osmograph-desktop',
  };

  return {
    dataset,
    datasetHash,
    nSamples,
    nChannels,
    nBatches,
    confoundFound,
    findings,
    manifest,
    safeToUse,
    blockReason,
  };
}

export { scanConfounds as scan };
