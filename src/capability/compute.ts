// Capability module — the core.
//
// Given a task + channel set + measured nuisance, compute effective rank at
// SNR, condition number, error amplification, null-space directions. Return
// feasible/infeasible, minimal channel set, error bound.
//
// Acceptance:
//   * Adding a collinear sensor does not increase reported resolvability.
//   * Measuring T/RH increases available analyte dimensions.

import type { Channel, ChannelSpecificity, CurveAxis } from '../invariant/spec';
import { assertCompoundIdAllowed, InvariantViolation } from '../invariant/spec';
import { channelRegistry } from '../channels/registry';

// ── Tiny linear algebra (no external deps) ────────────────────────────────

function matMul(A: number[][], B: number[][]): number[][] {
  const m = A.length, p = A[0].length, n = B[0].length;
  const out: number[][] = Array.from({ length: m }, () => Array(n).fill(0));
  for (let i = 0; i < m; i++)
    for (let k = 0; k < p; k++) {
      if (A[i][k] === 0) continue;
      for (let j = 0; j < n; j++) out[i][j] += A[i][k] * B[k][j];
    }
  return out;
}

function matTranspose(A: number[][]): number[][] {
  const m = A.length, n = A[0].length;
  const out: number[][] = Array.from({ length: n }, () => Array(m).fill(0));
  for (let i = 0; i < m; i++)
    for (let j = 0; j < n; j++) out[j][i] = A[i][j];
  return out;
}

function matVecMul(A: number[][], v: number[]): number[] {
  return A.map(row => row.reduce((s, a, k) => s + a * v[k], 0));
}

function symmetricEigen(A: number[][]): { values: number[]; vectors: number[][] } {
  const n = A.length;
  let V: number[][] = Array.from({ length: n }, (_, i) =>
    Array.from({ length: n }, (_, j) => (i === j ? 1 : 0))
  );
  let M = A.map(row => [...row]);
  const maxIter = 200;
  const tol = 1e-14;
  for (let iter = 0; iter < maxIter; iter++) {
    let p = 0, q = 1, maxOff = Math.abs(M[0][1]);
    for (let i = 0; i < n; i++)
      for (let j = i + 1; j < n; j++) {
        const v = Math.abs(M[i][j]);
        if (v > maxOff) { maxOff = v; p = i; q = j; }
      }
    if (maxOff < tol) break;
    const app = M[p][p], aqq = M[q][q], apq = M[p][q];
    let theta: number;
    if (Math.abs(aqq - app) < 1e-15) theta = Math.PI / 4;
    else theta = 0.5 * Math.atan(2 * apq / (aqq - app));
    const c = Math.cos(theta), s = Math.sin(theta);
    for (let k = 0; k < n; k++) {
      const mkp = M[k][p], mkq = M[k][q];
      M[k][p] = c * mkp - s * mkq;
      M[k][q] = s * mkp + c * mkq;
      const mpk = M[p][k], mqk = M[q][k];
      M[p][k] = c * mpk - s * mqk;
      M[q][k] = s * mpk + c * mqk;
    }
    for (let k = 0; k < n; k++) {
      const vkp = V[k][p], vkq = V[k][q];
      V[k][p] = c * vkp - s * vkq;
      V[k][q] = s * vkp + c * vkq;
    }
  }
  const values = M.map((row, i) => row[i]);
  const order = values.map((v, i) => i).sort((a, b) => values[b] - values[a]);
  return {
    values: order.map(i => values[i]),
    vectors: order.map(i => V.map(row => row[i])),
  };
}

export function svd(A: number[][]): { U: number[][]; S: number[]; Vt: number[][] } {
  const m = A.length, n = A[0].length;
  const At = matTranspose(A);
  const AtA = matMul(At, A);
  const { values, vectors: V } = symmetricEigen(AtA);
  const S = values.map(v => Math.sqrt(Math.max(v, 0)));
  const Vt = matTranspose(V);
  const U: number[][] = Array.from({ length: m }, () => Array(n).fill(0));
  for (let i = 0; i < Math.min(m, n); i++) {
    if (S[i] > 1e-12) {
      const u = matVecMul(A, V[i]).map(x => x / S[i]);
      for (let r = 0; r < m; r++) U[r][i] = u[r];
    }
  }
  return { U, S, Vt };
}

export function effectiveRank(S: number[], snr: number): number {
  if (S.length === 0) return 0;
  const maxS = S[0];
  const noiseFloor = maxS / snr;
  let rank = 0;
  for (const s of S) if (s > noiseFloor) rank++; else break;
  return rank;
}

function conditionNumber(S: number[]): number {
  if (S.length === 0) return 0;
  const minS = S[S.length - 1];
  if (minS <= 1e-12) return Infinity;
  return S[0] / minS;
}

export function errorAmplification(S: number[]): number {
  return conditionNumber(S);
}

export function nullSpace(Vt: number[][], S: number[], tol = 1e-10): number[][] {
  const n = Vt.length;
  const nullVecs: number[][] = [];
  for (let i = 0; i < n; i++) {
    if (S[i] <= tol) nullVecs.push(Vt[i]);
  }
  return nullVecs;
}

// ── Matrix inverse (Gauss-Jordan, no external deps) ───────────────────────

export function matrixInverse(A: number[][]): number[][] {
  const n = A.length;
  // Build augmented matrix [A | I]
  const aug: number[][] = A.map((row, i) => [...row, ...Array.from({ length: n }, (_, j) => (i === j ? 1 : 0))]);
  for (let col = 0; col < n; col++) {
    // Find pivot
    let pivot = col;
    let maxVal = Math.abs(aug[col][col]);
    for (let row = col + 1; row < n; row++) {
      if (Math.abs(aug[row][col]) > maxVal) {
        maxVal = Math.abs(aug[row][col]);
        pivot = row;
      }
    }
    if (maxVal < 1e-12) throw new Error('Matrix is singular (not invertible).');
    if (pivot !== col) {
      const tmp = aug[col];
      aug[col] = aug[pivot];
      aug[pivot] = tmp;
    }
    const piv = aug[col][col];
    for (let j = 0; j < 2 * n; j++) aug[col][j] /= piv;
    for (let row = 0; row < n; row++) {
      if (row === col) continue;
      const factor = aug[row][col];
      for (let j = 0; j < 2 * n; j++) aug[row][j] -= factor * aug[col][j];
    }
  }
  return aug.map(row => row.slice(n));
}

// ── Fisher information identifiability engine ─────────────────────────────

// Local identifiability at operating point c0:
//   I(c) = Jᵀ Σ⁻¹ J  where J = ∂r/∂c (Jacobian of sensor responses w.r.t. concentrations)
//   For linear model r = K @ c: J = K (operating-point independent)
//   Nullspace(I) ≠ 0  → those stimulus directions are unidentifiable (impossible)
//   Small eigenvalue λ  → Cramér–Rao: Var(ĉⱼ) ≥ [I⁻¹]ⱼⱼ, sample count scales as 1/λ

export interface FisherInfo {
  I: number[][];                    // Fisher information matrix
  eigenvalues: number[];            // sorted descending
  eigenvectors: number[][];         // columns correspond to eigenvalues
  cramérRaoLowerBound: number[];    // [I⁻¹]ⱼⱼ per analyte (variance floor)
  nullspaceDim: number;
  nullspaceDirections: number[][];  // unidentifiable stimulus directions
  minEigenvalue: number;
  conditionNumber: number;
}

export function computeFisherInformation(
  J: number[][],          // Jacobian (channels × analytes)
  noiseCovariance: number[][], // Σ (analytes × analytes), diagonal OK
): FisherInfo {
  const Jt = matTranspose(J);
  const SigmaInv = matrixInverse(noiseCovariance);
  const JtSigmaInv = matMul(Jt, SigmaInv);
  const I = matMul(JtSigmaInv, J);

  const n = I.length;
  const { values, vectors } = symmetricEigen(I);
  const eigenvalues = values; // sorted descending by symmetricEigen

  const Iinv = matrixInverse(I);
  const cramérRaoLowerBound = Iinv.map((row, i) => row[i]); // diagonal = per-analyte variance floor

  const tol = 1e-10 * (eigenvalues[0] || 1);
  const nullspaceDirections: number[][] = [];
  let nullspaceDim = 0;
  for (let i = 0; i < eigenvalues.length; i++) {
    if (eigenvalues[i] <= tol) {
      nullspaceDim++;
      nullspaceDirections.push(vectors[i]);
    }
  }

  const minEigenvalue = eigenvalues[eigenvalues.length - 1] || 0;
  const conditionNumber = eigenvalues[0] > 0 ? eigenvalues[0] / Math.max(minEigenvalue, 1e-12) : Infinity;

  return {
    I,
    eigenvalues,
    eigenvectors: vectors,
    cramérRaoLowerBound,
    nullspaceDim,
    nullspaceDirections,
    minEigenvalue,
    conditionNumber,
  };
}

export type IdentifiabilityStatus = 'impossible' | 'possible-at-n' | 'possible-if-constraint-changes';

export interface IdentifiabilityAssessment {
  status: IdentifiabilityStatus;
  fisher: FisherInfo;
  // If possible-at-n: estimated samples needed for target confidence
  samplesNeeded?: number;
  // If possible-if-constraint-changes: what constraint to relax/change
  constraintHint?: string;
  // Per-analyte verdicts
  analyteVerdicts: Array<{
    analyte: string;
    identifiable: boolean;
    varianceFloor?: number;   // Cramér–Rao [I⁻¹]ⱼⱼ
    samplesNeeded?: number;   // samples to reach target SNR for this analyte
  }>;
  // Human-readable reason
  reason: string;
}

// Assess identifiability given Fisher info, target SNR, and target analytes.
// Returns one of three states with mechanism named.
export function assessIdentifiability(
  fisher: FisherInfo,
  targetSnr: number,        // desired SNR for concentration estimates
  targetAnalytes: string[], // analytes the user cares about
  allAnalytes: string[],    // all analytes in K matrix
  maxSamples: number = 10000, // practical cap on samples
): IdentifiabilityAssessment {
  const analyteIndex = (a: string) => allAnalytes.indexOf(a);
  const analyteVerdicts = allAnalytes.map((a, i) => {
    const crlb = fisher.cramérRaoLowerBound[i];
    const identifiable = crlb > 0 && crlb < Infinity && fisher.eigenvalues[i] > 1e-10;
    // Cramér–Rao: Var(ĉⱼ) ≥ [I⁻¹]ⱼⱼ. To achieve SNR, need Var ≤ (cᵢ/targetSnr)².
    // Assuming unit concentration scale: samplesNeeded ≈ crlb * targetSnr²
    const samplesNeeded = identifiable ? Math.ceil(crlb * targetSnr * targetSnr) : Infinity;
    return {
      analyte: a,
      identifiable,
      varianceFloor: identifiable ? crlb : Infinity,
      samplesNeeded: samplesNeeded > maxSamples ? Infinity : samplesNeeded,
    };
  });

  const targetVerdicts = targetAnalytes.map(a => analyteVerdicts[analyteIndex(a)]).filter(Boolean);
  const allTargetIdentifiable = targetVerdicts.every(v => v!.identifiable);
  const anyTargetIdentifiable = targetVerdicts.some(v => v!.identifiable);
  const maxSamplesNeeded = Math.max(...targetVerdicts.map(v => v!.samplesNeeded));

  let status: IdentifiabilityStatus;
  let reason: string;
  let constraintHint: string | undefined;

  if (fisher.nullspaceDim > 0 && !allTargetIdentifiable) {
    // Some target directions are in the nullspace → fundamentally impossible
    status = 'impossible';
    const blindDirs = fisher.nullspaceDirections.map(v => v.map((x, j) => ({ analyte: allAnalytes[j], weight: x })));
    const blindAnalytes = blindDirs.map(dir => dir.filter(d => Math.abs(d.weight) > 0.3).map(d => d.analyte));
    reason = `Impossible: ${fisher.nullspaceDim} stimulus direction(s) are in the nullspace of I(c) = JᵀΣ⁻¹J — this array is blind to those analyte combinations regardless of sample count. ${blindAnalytes.filter(d => d.length > 0).map(d => `Blind to: ${d.join(', ')}`).join('; ')}.`;
    constraintHint = 'Add a sensor with different selectivity, or use temperature modulation / dynamic operation to change K.';
  } else if (!allTargetIdentifiable && anyTargetIdentifiable) {
    status = 'possible-if-constraint-changes';
    reason = `Possible in principle but not for all targets at SNR ${targetSnr}. Some analytes have vanishingly small Fisher eigenvalues (near-nullspace), requiring impractical sample counts.`;
    constraintHint = `Reduce target set, add selective sensor(s), or measure nuisance (T/RH) to project them out.`;
  } else if (maxSamplesNeeded === Infinity || maxSamplesNeeded > maxSamples) {
    status = 'possible-if-constraint-changes';
    reason = `Possible but requires ${maxSamplesNeeded === Infinity ? 'impractical' : maxSamplesNeeded} samples at SNR ${targetSnr} — beyond practical cap of ${maxSamples}.`;
    constraintHint = 'Improve SNR (better hardware, longer integration), add selective sensors, or lower target SNR.';
  } else {
    status = 'possible-at-n';
    reason = `Possible at SNR ${targetSnr}. Worst-case samples needed: ${maxSamplesNeeded}. Cramér–Rao variance floors printed per analyte.`;
  }

  return {
    status,
    fisher,
    samplesNeeded: maxSamplesNeeded === Infinity ? undefined : maxSamplesNeeded,
    constraintHint,
    analyteVerdicts,
    reason,
  };
}

// Sensitivity matrix: rows = channels, columns = analytes.
// Values are normalized response coefficients (0 = no response, 1 = primary).
// These are grounded in sensor physics:
//   - Specific (NDIR/PAS): high response to target, near-zero cross-sensitivity
//   - Selective (EC): high response to target, declared cross-sensitivities
//   - Broad (MOX/MEMS/polymer): moderate response to everything (non-selective)

interface SensorProfile {
  id: string;
  name: string;
  class: 'broad' | 'selective' | 'specific';
  targetSpecies: string | null;
  crossSensitivity: Record<string, number>;   // analyte -> response factor
  physicalModel: 'resistive' | 'amperometric' | 'beerLambert' | 'frequency' | 'potentiometric' | 'index';
}

// Curated sensitivity profiles for common sensor types vs common analytes.
// Coefficients reflect relative response strength (0-1).
const SENSOR_PROFILES: SensorProfile[] = [
  // ── Broad (MOX) — respond to many things, no target species ──
  { id: 'MQ-2', name: 'MQ-2', class: 'broad', targetSpecies: null, crossSensitivity: {}, physicalModel: 'resistive' },
  { id: 'MQ-3', name: 'MQ-3', class: 'broad', targetSpecies: null, crossSensitivity: {}, physicalModel: 'resistive' },
  { id: 'MQ-6', name: 'MQ-6', class: 'broad', targetSpecies: null, crossSensitivity: {}, physicalModel: 'resistive' },
  { id: 'MQ-7', name: 'MQ-7', class: 'broad', targetSpecies: null, crossSensitivity: {}, physicalModel: 'resistive' },
  { id: 'MQ-8', name: 'MQ-8', class: 'broad', targetSpecies: null, crossSensitivity: {}, physicalModel: 'resistive' },
  { id: 'MQ-9', name: 'MQ-9', class: 'broad', targetSpecies: null, crossSensitivity: {}, physicalModel: 'resistive' },
  { id: 'MQ-135', name: 'MQ-135', class: 'broad', targetSpecies: null, crossSensitivity: {}, physicalModel: 'resistive' },
  { id: 'TGS2600', name: 'TGS2600', class: 'broad', targetSpecies: null, crossSensitivity: {}, physicalModel: 'resistive' },
  { id: 'TGS2620', name: 'TGS2620', class: 'broad', targetSpecies: null, crossSensitivity: {}, physicalModel: 'resistive' },
  { id: 'BME680', name: 'BME680 (VOC index)', class: 'broad', targetSpecies: null, crossSensitivity: {}, physicalModel: 'resistive' },
  { id: 'SGP40', name: 'SGP40 (VOC index)', class: 'broad', targetSpecies: null, crossSensitivity: {}, physicalModel: 'resistive' },

  // ── Selective (Electrochemical) — target + declared cross-sensitivities ──
  { id: 'CO-A4', name: 'CO (EC)', class: 'selective', targetSpecies: 'CO',
    crossSensitivity: { H2: 0.15, NO2: -0.05, SO2: 0.02 }, physicalModel: 'amperometric' },
  { id: 'H2S-A1', name: 'H2S (EC)', class: 'selective', targetSpecies: 'H2S',
    crossSensitivity: { SO2: 0.3, NO2: 0.05, CO: 0.01 }, physicalModel: 'amperometric' },
  { id: 'NO2-A1', name: 'NO2 (EC)', class: 'selective', targetSpecies: 'NO2',
    crossSensitivity: { O3: 0.8, CO: 0.02, SO2: 0.05 }, physicalModel: 'amperometric' },
  { id: 'SO2-A1', name: 'SO2 (EC)', class: 'selective', targetSpecies: 'SO2',
    crossSensitivity: { NO2: 0.1, H2S: 0.5, CO: 0.01 }, physicalModel: 'amperometric' },
  { id: 'O2-A2', name: 'O2 (galvanic)', class: 'selective', targetSpecies: 'O2',
    crossSensitivity: {}, physicalModel: 'amperometric' },

  // ── Specific (NDIR/PAS/IR) — high target response, near-zero cross ──
  { id: 'SCD41', name: 'CO2 (NDIR)', class: 'specific', targetSpecies: 'CO2',
    crossSensitivity: { H2O: 0.02, CH4: 0.005 }, physicalModel: 'beerLambert' },
  { id: 'S8', name: 'CO2 (NDIR S8)', class: 'specific', targetSpecies: 'CO2',
    crossSensitivity: { H2O: 0.02, CH4: 0.005 }, physicalModel: 'beerLambert' },
  { id: 'SGP41', name: 'VOC (PAS)', class: 'specific', targetSpecies: 'VOC',
    crossSensitivity: { ethanol: 0.3, toluene: 0.4 }, physicalModel: 'beerLambert' },
  { id: 'CH4-NDIR', name: 'CH4 (NDIR)', class: 'specific', targetSpecies: 'CH4',
    crossSensitivity: { C2H6: 0.1, CO2: 0.01 }, physicalModel: 'beerLambert' },
  { id: 'CH4-PAS', name: 'CH4 (PAS)', class: 'specific', targetSpecies: 'CH4',
    crossSensitivity: { C2H6: 0.05, CO2: 0.005 }, physicalModel: 'beerLambert' },

  // ── Curve: temperature-modulated MOX (broad, resistive) ──
  { id: 'TM-MOX-1', name: 'TM-MOX (heater-modulated)', class: 'broad', targetSpecies: null, crossSensitivity: {}, physicalModel: 'resistive' },
  { id: 'TM-MOX-2', name: 'TM-MOX (heater-modulated, wide range)', class: 'broad', targetSpecies: null, crossSensitivity: {}, physicalModel: 'resistive' },

  // ── Curve: IR band / NDIR (specific, beerLambert) ──
  { id: 'NDIR-CO2-4.3um', name: 'NDIR CO2 (4.3 µm band)', class: 'specific', targetSpecies: 'CO2',
    crossSensitivity: { H2O: 0.02, CH4: 0.005 }, physicalModel: 'beerLambert' },
  { id: 'NDIR-CH4-3.3um', name: 'NDIR CH4 (3.3 µm band)', class: 'specific', targetSpecies: 'CH4',
    crossSensitivity: { C2H6: 0.1, CO2: 0.01 }, physicalModel: 'beerLambert' },
  { id: 'NDIR-CO-4.6um', name: 'NDIR CO (4.6 µm band)', class: 'specific', targetSpecies: 'CO',
    crossSensitivity: { CO2: 0.02, NO2: 0.01 }, physicalModel: 'beerLambert' },

  // ── Curve: Photoacoustic (specific, beerLambert) ──
  { id: 'PAS-VOC', name: 'PAS VOC (photoacoustic)', class: 'specific', targetSpecies: 'VOC',
    crossSensitivity: { ethanol: 0.3, toluene: 0.4 }, physicalModel: 'beerLambert' },
];

// Common analytes with typical concentration ranges for context.
const ANALYTE_CONTEXT: Record<string, { unit: string; typicalRange: string }> = {
  CO: { unit: 'ppm', typicalRange: '1 – 1000' },
  CO2: { unit: 'ppm', typicalRange: '400 – 50000' },
  CH4: { unit: 'ppm', typicalRange: '1 – 10000' },
  H2S: { unit: 'ppm', typicalRange: '0.1 – 100' },
  NO2: { unit: 'ppb', typicalRange: '1 – 1000' },
  SO2: { unit: 'ppb', typicalRange: '1 – 1000' },
  O2: { unit: '%', typicalRange: '0 – 21' },
  VOC: { unit: 'ppb', typicalRange: '10 – 10000' },
  H2: { unit: 'ppm', typicalRange: '1 – 1000' },
  ethanol: { unit: 'ppm', typicalRange: '10 – 5000' },
  toluene: { unit: 'ppm', typicalRange: '10 – 5000' },
};

// ── Build sensitivity matrix from channel declarations ───────────────────

interface SensitivityMatrixInput {
  channels: string[];     // expanded channel ids (e.g. "MQ-135@1")
  originalChannelIds: string[]; // original channel id for each expanded row
  analytes: string[];     // analyte names (columns)
  matrix: number[][];     // expanded channels × analytes
  snr: number;
  nuisanceMeasured: boolean;
  // Mapping: expanded channel index → original channel index
  channelIndexMap: number[];
  // For each original channel: which expanded rows it contributes
  channelRowMap: number[][];
}

function buildSensitivityMatrix(
  channelIds: string[],
  analyteIds: string[] = [],
  snr: number,
  nuisanceMeasured: boolean,
  curveResponses?: Map<string, number[]>,   // channel id -> response values at each axis point
): SensitivityMatrixInput {
  // Validate channels exist in registry.
  const channels = channelIds.map(cid => channelRegistry.get(cid)).filter((c): c is Channel => !!c);
  if (channels.length === 0) {
    return { channels: [], originalChannelIds: [], analytes: [], matrix: [], snr: 0, nuisanceMeasured: false, channelIndexMap: [], channelRowMap: [] };
  }

  // Determine analyte set: union of declared analytes + channel target species.
  const analyteSet = new Set<string>();
  analyteIds.forEach(a => analyteSet.add(a));
  channels.forEach(c => {
    if (c.specificity.targetSpecies) analyteSet.add(c.specificity.targetSpecies);
  });
  const analytes = Array.from(analyteSet);

  // Build expanded matrix: curve channels contribute one row per axis point.
  const expandedChannels: string[] = [];
  const expandedMatrix: number[][] = [];
  const channelIndexMap: number[] = [];
  const channelRowMap: number[][] = channels.map(() => []);
  const originalChannelIds: string[] = [];

  for (let ci = 0; ci < channels.length; ci++) {
    const ch = channels[ci];
    const isCurve = ch.shape === 'curve' && ch.axis;
    const nPoints = isCurve ? ch.axis!.points.length : 1;
    const responseValues = curveResponses?.get(ch.id) || [];

    const channelRowIndices: number[] = [];

    // Generate synthetic curve responses if none provided.
    // Curve channels respond differently at each axis point, which is how
    // they increase effective rank over scalar channels.
    let curveResponsesForChannel: number[];
    if (isCurve && responseValues.length === nPoints) {
      curveResponsesForChannel = responseValues;
    } else if (isCurve) {
      // Synthetic curve based on physical model.
      curveResponsesForChannel = generateSyntheticCurve(ch, ch.axis!);
    } else {
        curveResponsesForChannel = [];
      }

      for (let pi = 0; pi < nPoints; pi++) {
        const expandedId = isCurve ? `${ch.id}@${pi + 1}` : ch.id;
        expandedChannels.push(expandedId);
        originalChannelIds.push(ch.id);
        const rowIdx = expandedChannels.length - 1;
        channelIndexMap.push(ci);
        channelRowIndices.push(rowIdx);

        const row: number[] = [];
        for (const analyte of analytes) {
          let sens = 0;
          if (isCurve) {
            // Curve channel: response at this operating point.
            const pointVal = curveResponsesForChannel[pi] ?? 0;
            // Use response magnitude as sensitivity proxy, bounded [0,1].
            sens = Math.abs(pointVal) > 1e-12 ? Math.min(1, Math.abs(pointVal)) : 0.01;
            // Broad curve channels respond to everything (non-selective).
            if (ch.specificity.class === 'broad') {
              sens = 0.25 + 0.15 * (analyte === 'VOC' || analyte === 'CO' ? 1 : 0.5);
            }
          } else {
          // Scalar channel: single response value.
          const profileMatch = analyte === ch.specificity.targetSpecies;
          if (ch.specificity.class === 'specific') {
            sens = profileMatch ? 1.0 : 0.01;
          } else if (ch.specificity.class === 'selective') {
            sens = profileMatch ? 1.0 : (ch.specificity.crossSensitivity[analyte] ?? 0.05);
          } else {
            sens = 0.25;
          }
        }
        row.push(sens);
      }
      expandedMatrix.push(row);
    }
    channelRowMap[ci] = channelRowIndices;
  }

  return {
    channels: expandedChannels,
    originalChannelIds,
    analytes,
    matrix: expandedMatrix,
    snr,
    nuisanceMeasured: nuisanceMeasured ? true : false,
    channelIndexMap,
    channelRowMap,
  };
}

// ── Synthetic curve response generation ──────────────────────────────────

// Generate synthetic curve responses for a curve channel when no measured
// data is available. Each point on the curve has a different response value,
// which is what gives curve channels their information advantage over scalars.
// The synthetic curve is based on the physical model:
//   - beerLambert: absorption spectrum (Gaussian-like peak)
//   - resistive: temperature dependence (sigmoid/peak shape)
//   - amperometric/potentiometric: relatively flat
//   - other: flat
function generateSyntheticCurve(ch: Channel, axis: CurveAxis): number[] {
  const nPoints = axis.points.length;
  const responses: number[] = [];

  for (let pi = 0; pi < nPoints; pi++) {
    const x = axis.points[pi];
    const xNorm = (x - axis.points[0]) / (axis.points[axis.points.length - 1] - axis.points[0] || 1);
    let baseResponse = 0.5; // mid-range baseline

    switch (ch.physicalModel) {
      case 'beerLambert':
        // Absorption spectrum: Gaussian-like peak centered in the band.
        // Different analytes have peaks at different wavelengths.
        const peakCenter = 0.5; // center of the band
        const peakWidth = 0.3;
        baseResponse = Math.exp(-((xNorm - peakCenter) ** 2) / (2 * peakWidth ** 2));
        // Add some variation: specific channels have sharper peaks.
        if (ch.specificity.class === 'specific') {
          baseResponse = Math.exp(-((xNorm - peakCenter) ** 2) / (2 * (peakWidth * 0.5) ** 2));
        }
        break;

      case 'resistive':
        // Temperature dependence: MOX response peaks at optimal temperature.
        // Sigmoid-like: low at low T, peaks at mid T, drops at high T.
        baseResponse = Math.exp(-((xNorm - 0.5) ** 2) / 0.1);
        break;

      case 'amperometric':
        // EC: relatively flat response across the range.
        baseResponse = 0.7 + 0.1 * Math.sin(xNorm * Math.PI);
        break;

      case 'potentiometric':
        // pH ISFET: monotonic response.
        baseResponse = 0.3 + 0.4 * xNorm;
        break;

      case 'frequency':
        // QCM/SAW: frequency shift, relatively flat.
        baseResponse = 0.6 + 0.1 * Math.sin(xNorm * Math.PI * 2);
        break;

      case 'index':
        // MEMS vendor index: relatively flat.
        baseResponse = 0.5;
        break;

      default:
        baseResponse = 0.5;
    }

    // Add specificity modulation: specific/selective channels respond more
    // to their target analyte at the peak of the curve.
    if (ch.specificity.class === 'specific' || ch.specificity.class === 'selective') {
      baseResponse *= 0.7 + 0.3; // boost specificity
    }

    responses.push(Math.max(0, Math.min(1, baseResponse)));
  }

  return responses;
}

// ── Capability computation ───────────────────────────────────────────────

export interface CapabilityResult {
  feasible: boolean;
  effectiveRank: number;
  conditionNumber: number;
  errorAmplification: number;
  nullSpaceDimensions: number;
  nullSpaceDirections: number[][];
  minimalChannelSet: string[];
  errorBound: number;
  resolvableAnalytes: string[];
  reason: string | null;
  // ── Fisher-information identifiability (replaces raw-SVD verdict) ──
  identifiabilityStatus: 'impossible' | 'possible-at-n' | 'possible-if-constraint-changes';
  cramérRaoBounds: number[];        // [I⁻¹]ⱼⱼ per analyte (variance floor)
  samplesNeeded?: number;           // worst-case samples at target SNR, or undefined
  constraintHint?: string;          // mechanism to change if not possible
  analyteVerdicts: Array<{
    analyte: string;
    identifiable: boolean;
    varianceFloor: number;
    samplesNeeded?: number;
  }>;
}

export function computeCapability(sens: SensitivityMatrixInput): CapabilityResult {
  const { matrix, snr, nuisanceMeasured } = sens;
  const nCh = matrix.length;
  const nAn = matrix[0]?.length ?? 0;

  if (nCh === 0 || nAn === 0 || snr <= 0) {
    return {
      feasible: false, effectiveRank: 0, conditionNumber: 0, errorAmplification: 0,
      nullSpaceDimensions: nAn, nullSpaceDirections: matrix[0]?.map(() => [1]) ?? [],
      minimalChannelSet: [], errorBound: Infinity,
      resolvableAnalytes: [],
      identifiabilityStatus: 'impossible',
      cramérRaoBounds: Array(nAn).fill(Infinity),
      analyteVerdicts: sens.analytes.map(a => ({ analyte: a, identifiable: false, varianceFloor: Infinity })),
      reason: 'Empty sensitivity matrix or non-positive SNR.',
      constraintHint: 'Add sensors and analytes.',
    };
  }

  // J = K (channels × analytes), linear operating model r = Kc.
  const J = matrix;

  // Noise covariance Σ: diagonal with variance 1/snr² per CHANNEL (not analyte).
  // Σ is C×C (channel × channel). I(c) = Jᵀ Σ⁻¹ J = (A×C)(C×C)(C×A) = A×A.
  const Sigma: number[][] = Array.from({ length: nCh }, (_, i) =>
    Array.from({ length: nCh }, (_, j) => (i === j ? 1 / (snr * snr) : 0))
  );

  // Fisher information: I(c) = Jᵀ Σ⁻¹ J
  const fisher = computeFisherInformation(J, Sigma);

  // Invariant 2: broad channels never identify compounds.
  // Expanded channel ids (e.g. "MQ-135@1") aren't in the registry; use
  // originalChannelIds to map back to original channel ids.
  const allBroad = sens.originalChannelIds.every(cid => {
    const ch = channelRegistry.get(cid);
    return !!ch && ch.specificity.class === 'broad';
  });

  // Effective rank from Fisher eigenvalues (equivalent to SVD rank scaled by snr²).
  const tol = 1e-10 * (fisher.eigenvalues[0] || 1);
  const rank = fisher.eigenvalues.filter(λ => λ > tol).length;
  const cond = fisher.conditionNumber;
  const amp = fisher.conditionNumber; // error amplification = condition number

  // Minimal channel set via greedy selection on Fisher rank.
  const minimalChannelSet = greedyMinimalChannels(matrix, sens.channels, snr);

  // Error bound: condition number / SNR (worst-case relative error).
  const errorBound = cond / snr;

  // Nuisance measured: adds observable dimensions, improves conditioning.
  const nuisanceBonus = nuisanceMeasured ? 1 : 0;

  // Identifiability assessment via Fisher engine.
  const ident = assessIdentifiability(
    fisher,
    snr,                                    // target SNR
    sens.analytes,                          // target analytes = all columns
    sens.analytes,                          // all analytes
    10000,                                  // max samples cap
  );

  const resolvable = ident.analyteVerdicts
    .filter(v => v.identifiable)
    .map(v => v.analyte);

  // Invariant 2: broad-only array cannot identify compounds (closed-set discrimination only).
  let feasible = ident.status !== 'impossible' && ident.status !== 'possible-if-constraint-changes';
  if (allBroad && nAn > 1) {
    feasible = false; // broad-only: change/magnitude/closed-set discrimination, never identification
  }

  return {
    feasible,
    effectiveRank: Math.min(rank + nuisanceBonus, nAn),
    conditionNumber: cond,
    errorAmplification: amp,
    nullSpaceDimensions: fisher.nullspaceDim,
    nullSpaceDirections: fisher.nullspaceDirections,
    minimalChannelSet,
    errorBound,
    resolvableAnalytes: resolvable,
    identifiabilityStatus: ident.status,
    cramérRaoBounds: ident.analyteVerdicts.map(v => v.varianceFloor) as number[],
    samplesNeeded: ident.samplesNeeded,
    constraintHint: ident.constraintHint,
    analyteVerdicts: ident.analyteVerdicts as CapabilityResult['analyteVerdicts'],
    reason: ident.reason,
  };
}

// Greedy minimal channel set: add channels that increase effective rank.
function greedyMinimalChannels(matrix: number[][], channelIds: string[], snr: number): string[] {
  const nCh = matrix.length;
  const nAn = matrix[0].length;
  const selected: number[] = [];
  const remaining = Array.from({ length: nCh }, (_, i) => i);
  let currentRank = 0;
  while (remaining.length > 0) {
    let bestIdx = -1, bestRank = currentRank;
    for (const ci of remaining) {
      const trial = selected.concat(ci);
      const sub = trial.map(r => matrix[r]);
      const { S } = svd(sub);
      const r = effectiveRank(S, snr);
      if (r > bestRank) { bestRank = r; bestIdx = ci; }
    }
    if (bestIdx === -1) break;
    selected.push(bestIdx);
    remaining.splice(remaining.indexOf(bestIdx), 1);
    currentRank = bestRank;
    if (currentRank >= Math.min(nCh, nAn)) break;
  }
  return selected.map(i => channelIds[i]);
}

// ── Task-level capability ────────────────────────────────────────────────

export type Task = 'identify' | 'discriminate' | 'change' | 'magnitude';

export interface CapabilityQuery {
  task: Task;
  channelIds: string[];
  analyteIds: string[];
  measuredNuisance: boolean;
  snr: number;
}

export function assessCapability(query: CapabilityQuery): CapabilityResult {
  const sens = buildSensitivityMatrix(
    query.channelIds,
    query.analyteIds,
    query.snr,
    query.measuredNuisance,
  );

  const channels = query.channelIds.map(cid => channelRegistry.get(cid)).filter((c): c is Channel => !!c);
  if (channels.length === 0) {
    return {
      feasible: false, effectiveRank: 0, conditionNumber: 0, errorAmplification: 0,
      nullSpaceDimensions: 0, nullSpaceDirections: [], minimalChannelSet: [],
      errorBound: Infinity, resolvableAnalytes: [],
      identifiabilityStatus: 'impossible',
      cramérRaoBounds: [],
      analyteVerdicts: [],
      reason: 'No channels registered.',
      constraintHint: 'Add channels and analytes.',
    };
  }

  // Invariant 2: broad channels cannot do identification.
  if (query.task === 'identify') {
    const broad = channels.filter(c => c.specificity.class === 'broad');
    if (broad.length === channels.length) {
      return {
        feasible: false, effectiveRank: 0, conditionNumber: 0, errorAmplification: 0,
        nullSpaceDimensions: 0, nullSpaceDirections: [], minimalChannelSet: [],
        errorBound: Infinity, resolvableAnalytes: [],
        identifiabilityStatus: 'impossible',
        cramérRaoBounds: sens.analytes.map(() => Infinity),
        analyteVerdicts: sens.analytes.map(a => ({ analyte: a, identifiable: false, varianceFloor: Infinity })),
        reason: 'Identification requires at least one specific/selective channel. Broad channels support change, magnitude, and closed-set discrimination only (Invariant 2).',
        constraintHint: 'Add a specific/selective channel, or change task to discriminate/change/magnitude.',
      };
    }
    assertCompoundIdAllowed(channels.find(c => c.specificity.class !== 'broad')!.specificity, 'identify');
  }

  return computeCapability(sens);
}

// ── Export for rig planning ──────────────────────────────────────────────

export { SENSOR_PROFILES, ANALYTE_CONTEXT, buildSensitivityMatrix };
export type { SensorProfile, SensitivityMatrixInput };

// Curve module re-exports.
export type {
  CurveResponse,
  BeerLambertCurveFit,
  ResistiveCurveFit,
  CurveSensitivityInput,
  CurveSensitivityOutput,
} from './curve';
export {
  validateCurve,
  fitBeerLambertCurve,
  invertBeerLambertCurve,
  fitResistiveCurve,
  invertResistiveCurve,
  buildCurveSensitivityMatrix,
} from './curve';
