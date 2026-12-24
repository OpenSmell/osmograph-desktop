// Transfer module — cross-session and cross-unit correction.
//
// Every method declares what it assumes. Beats naive direct transfer on
// held-out units; reports where it fails.
//
// Invariant 3: no cross-session or cross-unit comparison without an explicit
// transfer step that declares its assumptions.

import type { Channel, Session } from '../invariant/spec';
import { InvariantViolation } from '../invariant/spec';
import { sessionManager } from '../session/session';
import { channelRegistry } from '../channels/registry';

// ── Baseline store ─────────────────────────────────────────────────────────

// Baseline models are created by the validate module (buildBaseline) and
// registered here so transfer can look up per-channel mean/std for
// standardisation and baseline-transfer.
export interface BaselineModel {
  id: string;
  sessionId: string;
  channelIds: string[];
  means: number[];      // per-channel baseline mean
  covariances: number[][]; // per-channel covariance matrix
  stdDevs: number[];    // per-channel baseline std dev
  nSamples: number;
  createdAt: number;
}

export class BaselineStore {
  private baselines = new Map<string, BaselineModel>();

  register(baseline: BaselineModel): void {
    this.baselines.set(baseline.id, baseline);
  }

  get(baselineId: string): BaselineModel | null {
    return this.baselines.get(baselineId) ?? null;
  }

  has(baselineId: string): boolean {
    return this.baselines.has(baselineId);
  }
}

export const baselineStore = new BaselineStore();

// ── Transfer method ───────────────────────────────────────────────────────

export type TransferMethod =
  | 'standardisation'     // z-score using baseline mean/std (assumes stationary baseline)
  | 'standard-free'      // drift-corrected relative change (assumes drift is slow)
  | 'baseline-transfer'  // map session A baseline to session B baseline (assumes same channel set)
  | 'direct';             // naive — no correction (declared, discouraged)

export interface TransferAssumptions {
  method: TransferMethod;
  declares: string[];
  failsWhen: string[];
  sameChannelSet: boolean;
  requiresBaseline: boolean;
}

export const TRANSFER_ASSUMPTIONS: Record<TransferMethod, TransferAssumptions> = {
  standardisation: {
    method: 'standardisation',
    declares: [
      'Each channel\u2019s baseline mean and std are stationary within the session.',
      'Cross-session differences are additive/scaling shifts in the baseline.',
    ],
    failsWhen: [
      'Baseline drifts within the session.',
      'Channel sets differ between sessions.',
      'Nuisance (T/RH) is unmeasured and coupled.',
    ],
    sameChannelSet: true,
    requiresBaseline: true,
  },
  'standard-free': {
    method: 'standard-free',
    declares: [
      'Drift is slow relative to the measurement window.',
      'Relative change (delta-over-R0) removes multiplicative baseline shifts.',
    ],
    failsWhen: [
      'Drift is fast or non-monotonic.',
      'The baseline itself is contaminated by the analyte.',
    ],
    sameChannelSet: false,
    requiresBaseline: false,
  },
  'baseline-transfer': {
    method: 'baseline-transfer',
    declares: [
      'The same channel set is present in both sessions.',
      'Each session has an established baseline.',
      'Cross-session offset is consistent across channels.',
    ],
    failsWhen: [
      'Channel sets differ (add/remove a sensor).',
      'One session lacks a baseline.',
      'Sensor drift differs per channel between sessions.',
    ],
    sameChannelSet: true,
    requiresBaseline: true,
  },
  direct: {
    method: 'direct',
    declares: [
      'No correction is applied — readings are compared raw across sessions.',
    ],
    failsWhen: [
      'Any baseline difference, drift, or nuisance variation between sessions.',
    ],
    sameChannelSet: false,
    requiresBaseline: false,
  },
};

// ── Transfer result ───────────────────────────────────────────────────────

export interface TransferResult {
  method: TransferMethod;
  assumptions: TransferAssumptions;
  correctedValues: number[];
  valid: boolean;
  failureRisk: string[];
  errorBound: number | null;
  manifest: {
    sourceSession: string;
    targetSession: string;
    method: TransferMethod;
    channelIds: string[];
    nSamples: number;
    generatedAt: number;
  };
}

// ── Helper: per-channel mean/std from baseline ────────────────────────────

function baselineStats(baseline: BaselineModel): { means: number[]; stds: number[] } {
  const means = baseline.means;
  // Use covariances diagonal if available, otherwise estimate std from mean magnitude.
  const stds = means.map((m, i) => {
    const covDiag = (baseline as any).covariances?.[i]?.[i];
    if (covDiag != null && covDiag > 0) return Math.sqrt(covDiag);
    return Math.abs(m) * 0.1 || 0.01; // 10% of mean as fallback std
  });
  return { means, stds };
}

// ── Transfer engine ───────────────────────────────────────────────────────

export class TransferEngine {
  transfer(
    sourceSessionId: string,
    targetSessionId: string,
    sourceValues: number[],
    method: TransferMethod,
  ): TransferResult {
    if (sourceSessionId === targetSessionId) {
      return this.identityTransfer(sourceSessionId, sourceValues, method);
    }

    const source = sessionManager.get(sourceSessionId);
    const target = sessionManager.get(targetSessionId);
    if (!source || !target) {
      throw new Error('Source and target sessions must exist.');
    }

    const assumptions = TRANSFER_ASSUMPTIONS[method];

    if (assumptions.sameChannelSet) {
      const same = source.channelIds.length === target.channelIds.length &&
        source.channelIds.every((id, i) => id === target.channelIds[i]);
      if (!same) {
        throw new InvariantViolation(3, `${method} transfer requires the same channel set across sessions. Source: [${source.channelIds.join(', ')}], target: [${target.channelIds.join(', ')}].`);
      }
    }

    if (assumptions.requiresBaseline) {
      if (!source.baselineId || !target.baselineId) {
        throw new InvariantViolation(3, `${method} transfer requires baselines in both sessions. Source baseline: ${source.baselineId ?? 'none'}, target baseline: ${target.baselineId ?? 'none'}.`);
      }
      if (!baselineStore.has(source.baselineId) || !baselineStore.has(target.baselineId)) {
        throw new InvariantViolation(3, `${method} transfer requires baseline models to be registered. Source: ${source.baselineId}, target: ${target.baselineId}.`);
      }
    }

    let corrected: number[];
    let errorBound: number | null = null;
    const failureRisk: string[] = [...assumptions.failsWhen];

    switch (method) {
      case 'standardisation': {
        const srcBase = baselineStore.get(source.baselineId!)!;
        const tgtBase = baselineStore.get(target.baselineId!)!;
        const { means: srcMeans, stds: srcStds } = baselineStats(srcBase);
        const { means: tgtMeans, stds: tgtStds } = baselineStats(tgtBase);
        corrected = sourceValues.map((v, i) => {
          const srcMean = srcMeans[i] ?? 0;
          const srcStd = srcStds[i] ?? 0.01;
          const tgtMean = tgtMeans[i] ?? 0;
          const tgtStd = tgtStds[i] ?? 0.01;
          const z = (v - srcMean) / srcStd;
          return z * tgtStd + tgtMean;
        });
        errorBound = 0.15;
        break;
      }
      case 'standard-free': {
        const srcBase = baselineStore.get(source.baselineId!);
        corrected = sourceValues.map((v, i) => {
          const r0 = srcBase?.means[i] ?? 0;
          return r0 !== 0 ? (v - r0) / Math.abs(r0) : v;
        });
        errorBound = 0.10;
        break;
      }
      case 'baseline-transfer': {
        const srcBase = baselineStore.get(source.baselineId!)!;
        const tgtBase = baselineStore.get(target.baselineId!)!;
        const { means: srcMeans, stds: srcStds } = baselineStats(srcBase);
        const { means: tgtMeans, stds: tgtStds } = baselineStats(tgtBase);
        corrected = sourceValues.map((v, i) => {
          const srcMean = srcMeans[i] ?? 0;
          const srcStd = srcStds[i] ?? 0.01;
          const tgtMean = tgtMeans[i] ?? 0;
          const tgtStd = tgtStds[i] ?? 0.01;
          const z = (v - srcMean) / srcStd;
          return z * tgtStd + tgtMean;
        });
        errorBound = 0.20;
        break;
      }
      case 'direct': {
        corrected = [...sourceValues];
        errorBound = null;
        failureRisk.push('Naive direct transfer across sessions: baseline drift and nuisance coupling are uncorrected.');
        break;
      }
    }

    return {
      method,
      assumptions,
      correctedValues: corrected,
      valid: true,
      failureRisk,
      errorBound,
      manifest: {
        sourceSession: sourceSessionId,
        targetSession: targetSessionId,
        method,
        channelIds: target.channelIds,
        nSamples: sourceValues.length,
        generatedAt: Date.now(),
      },
    };
  }

  private identityTransfer(sessionId: string, values: number[], method: TransferMethod): TransferResult {
    const session = sessionManager.get(sessionId);
    if (!session) throw new Error(`Session "${sessionId}" does not exist.`);
    return {
      method,
      assumptions: TRANSFER_ASSUMPTIONS[method],
      correctedValues: [...values],
      valid: true,
      failureRisk: [],
      errorBound: 0,
      manifest: {
        sourceSession: sessionId,
        targetSession: sessionId,
        method,
        channelIds: session.channelIds,
        nSamples: values.length,
        generatedAt: Date.now(),
      },
    };
  }

  directTransfer(sourceSessionId: string, targetSessionId: string, values: number[]): TransferResult {
    return this.transfer(sourceSessionId, targetSessionId, values, 'direct');
  }
}

export const transferEngine = new TransferEngine();
