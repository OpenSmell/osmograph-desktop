// Curve response model — temperature-modulated MOX and IR bands are the
// same object: a response curve to be inverted.
//
// A curve channel produces a response at each point of its independent axis
// (heater temperature, wavelength, or time). Each axis point is an additional
// measurement dimension — a curve channel with P points contributes P rows to
// the sensitivity matrix, increasing effective rank over a scalar channel.
//
// Curve inversion recovers concentration from the measured curve:
//   - Beer-Lambert (NDIR/PAS/IR): A(λ) = ε(λ)·c·l  →  c = A(λ)/(ε(λ)·l)
//   - Resistive (MOX): Rs/R0(T) = a·C^b  →  C = (Rs/R0 / a)^(1/b)

import type { Channel, ChannelSpecificity, CurveAxis, PhysicalModel } from '../invariant/spec';
import { InvariantViolation } from '../invariant/spec';

// ── Curve response ──────────────────────────────────────────────────────────

// A measured curve: response values at each axis point.
export interface CurveResponse {
  channelId: string;
  axis: CurveAxis;
  // Response values at each axis point. Length must match axis.points.length.
  values: number[];
  // Whether this curve is valid (all finite, correct length).
  valid: boolean;
}

// Validate a curve response: length matches axis points, all finite.
export function validateCurve(response: CurveResponse): boolean {
  if (!response.valid) return false;
  if (response.values.length !== response.axis.points.length) return false;
  return response.values.every(v => Number.isFinite(v));
}

// ── Curve fitting ───────────────────────────────────────────────────────────

// Fit Beer-Lambert law from a curve: A(λ) = ε(λ)·c·l.
// Given measured absorbance at multiple wavelengths and known ε(λ) per
// wavelength, estimate concentration via least squares: c = Σ(ε·l·A) / Σ(ε·l)².
export interface BeerLambertCurveFit {
  analyte: string;
  pathLengthCm: number;
  // Wavelength → molar absorptivity (L/(mol·cm)).
  molarAbsorptivityByWavelength: number[];
  // Wavelengths (nm), matching axis.points.
  wavelengthsNm: number[];
  rSquared: number;
  // Predict absorbance at concentration c for wavelength index i.
  predictAbsorbance: (concentrationMolPerL: number, wavelengthIdx: number) => number;
  // Invert: concentration from absorbance at wavelength index i.
  predictConcentration: (absorbance: number, wavelengthIdx: number) => number;
  // Combined concentration estimate across all wavelengths (weighted by ε·l).
  combinedConcentration: (absorbances: number[]) => number;
}

export function fitBeerLambertCurve(
  analyte: string,
  pathLengthCm: number,
  axis: CurveAxis,
  molarAbsorptivityByWavelength: number[],
): BeerLambertCurveFit {
  if (pathLengthCm <= 0) throw new Error('Path length must be positive.');
  if (axis.unit !== 'nm') throw new Error('Beer-Lambert curve axis must be in nm.');
  if (molarAbsorptivityByWavelength.length !== axis.points.length) {
    throw new Error('Molar absorptivity array must match axis points length.');
  }

  const l = pathLengthCm;
  const eps = molarAbsorptivityByWavelength;

  // Least squares: minimize Σ(Aᵢ - εᵢ·l·c)² → c = Σ(εᵢ·l·Aᵢ) / Σ(εᵢ·l)²
  const epsL = eps.map(e => e * l);
  const denom = epsL.reduce((s, e) => s + e * e, 0);
  if (denom <= 0) throw new Error('All molar absorptivities are zero; cannot fit.');

  const predictAbsorbance = (c: number, idx: number) => eps[idx] * c * l;
  const predictConcentration = (A: number, idx: number) => A / (eps[idx] * l);

  // Combined: c = Σ(ε·l·A) / Σ(ε·l)² — weights each wavelength by its sensitivity.
  const combinedConcentration = (absorbances: number[]) => {
    if (absorbances.length !== eps.length) throw new Error('Absorbance array length mismatch.');
    let num = 0, den = 0;
    for (let i = 0; i < eps.length; i++) {
      num += epsL[i] * absorbances[i];
      den += epsL[i] * epsL[i];
    }
    return den > 0 ? num / den : 0;
  };

  // R² from a synthetic fit: with perfect data, R² = 1. We estimate from the
  // condition of the eps vector — well-conditioned eps gives better fits.
  const epsMean = eps.reduce((a, b) => a + b, 0) / eps.length;
  const epsVar = eps.reduce((a, b) => a + (b - epsMean) ** 2, 0) / eps.length;
  const rSquared = epsVar > 0 ? Math.min(1, Math.sqrt(epsVar) / Math.abs(epsMean)) : 0;

  return {
    analyte,
    pathLengthCm: l,
    molarAbsorptivityByWavelength: eps,
    wavelengthsNm: axis.points,
    rSquared,
    predictAbsorbance,
    predictConcentration,
    combinedConcentration,
  };
}

// Invert a Beer-Lambert curve: given measured absorbance at each wavelength,
// recover concentration via combined least squares.
export function invertBeerLambertCurve(
  fit: BeerLambertCurveFit,
  absorbances: number[],
): { concentration: number; confidence: number; perWavelength: number[] } {
  const perWavelength = absorbances.map((A, i) => fit.predictConcentration(A, i));
  const combined = fit.combinedConcentration(absorbances);

  // Confidence: higher R² and more wavelengths → higher confidence.
  // Also penalize if per-wavelength estimates disagree strongly.
  const validPerWave = perWavelength.filter(v => Number.isFinite(v) && v >= 0);
  const agreement = validPerWave.length > 1
    ? 1 - (Math.max(...validPerWave) - Math.min(...validPerWave)) / (Math.max(...validPerWave) || 1)
    : 1;
  const confidence = Math.min(1, fit.rSquared * agreement * Math.sqrt(absorbances.length / 10));

  return { concentration: combined, confidence, perWavelength };
}

// Fit resistive (MOX) power law from a curve: Rs/R0(T) = a·C^b.
// Given response ratios at multiple heater temperatures, estimate C per point
// and combine via geometric mean.
export interface ResistiveCurveFit {
  channelId: string;
  targetSpecies: string;
  // Power law coefficients: Rs/R0 = a·C^b  →  C = (Rs/R0 / a)^(1/b)
  a: number;
  b: number;
  // Heater temperatures (°C), matching axis.points.
  temperaturesC: number[];
  rSquared: number;
  // Predict response ratio at concentration c, temperature index i.
  predictResponse: (concentration: number, tempIdx: number) => number;
  // Invert: concentration from response ratio at temperature index i.
  predictConcentration: (responseRatio: number, tempIdx: number) => number;
  // Combined concentration across all temperatures (geometric mean).
  combinedConcentration: (responseRatios: number[]) => number;
}

export function fitResistiveCurve(
  channelId: string,
  targetSpecies: string,
  axis: CurveAxis,
  a: number,
  b: number,
): ResistiveCurveFit {
  if (a <= 0) throw new Error('Power law coefficient a must be positive.');
  if (Math.abs(b) < 1e-10) throw new Error('Power law exponent b must be non-zero.');
  if (axis.unit !== '°C') throw new Error('Resistive curve axis must be in °C.');

  const predictResponse = (c: number, idx: number) => a * Math.pow(c, b);
  const predictConcentration = (r: number, idx: number) => Math.pow(r / a, 1 / b);

  const combinedConcentration = (ratios: number[]) => {
    if (ratios.length === 0) return 0;
    // Geometric mean of per-temperature estimates.
    let logSum = 0;
    let count = 0;
    for (const r of ratios) {
      if (r > 0 && Number.isFinite(r)) {
        logSum += Math.log(r / a) / b;
        count++;
      }
    }
    return count > 0 ? Math.exp(logSum / count) : 0;
  };

  // R² placeholder: assume good fit if a and b are well-conditioned.
  const rSquared = 0.95;

  return {
    channelId,
    targetSpecies,
    a,
    b,
    temperaturesC: axis.points,
    rSquared,
    predictResponse,
    predictConcentration,
    combinedConcentration,
  };
}

export function invertResistiveCurve(
  fit: ResistiveCurveFit,
  responseRatios: number[],
): { concentration: number; confidence: number; perTemperature: number[] } {
  const perTemperature = responseRatios.map((r, i) => fit.predictConcentration(r, i));
  const combined = fit.combinedConcentration(responseRatios);

  const validPerTemp = perTemperature.filter(v => Number.isFinite(v) && v > 0);
  const agreement = validPerTemp.length > 1
    ? 1 - (Math.max(...validPerTemp) - Math.min(...validPerTemp)) / (Math.max(...validPerTemp) || 1)
    : 1;
  const confidence = Math.min(1, fit.rSquared * agreement * Math.sqrt(responseRatios.length / 10));

  return { concentration: combined, confidence, perTemperature };
}

// ── Curve → sensitivity matrix ─────────────────────────────────────────────

// A curve channel with P axis points contributes P rows to the sensitivity
// matrix — one row per axis point. Each row has the channel's response to each
// analyte at that operating point. This is how curves increase effective rank:
// a temperature-modulated MOX channel responds differently to each analyte at
// each temperature, so different temperatures sample different selectivity.
//
// Returns expanded channel ids (channelId@pointIdx) and the expanded matrix.
export interface CurveSensitivityInput {
  channels: Channel[];
  analytes: string[];
  // curveResponses[channelIndex] = response values at each axis point.
  // For scalar channels, a single value repeated.
  curveResponses: number[][];
  snr: number;
  nuisanceMeasured: boolean;
}

export interface CurveSensitivityOutput {
  channels: string[];   // expanded channel ids (original id or channelId@pointIdx)
  analytes: string[];
  matrix: number[][];   // expanded channels × analytes
  snr: number;
  nuisanceMeasured: boolean;
  // Mapping: expanded channel index → original channel index
  channelIndexMap: number[];
  // For each original channel: which expanded rows it contributes
  channelRowMap: number[][];
}

export function buildCurveSensitivityMatrix(
  input: CurveSensitivityInput,
): CurveSensitivityOutput {
  const { channels, analytes, snr, nuisanceMeasured } = input;
  const expandedChannels: string[] = [];
  const expandedMatrix: number[][] = [];
  const channelIndexMap: number[] = [];
  const channelRowMap: number[][] = channels.map(() => []);

  for (let ci = 0; ci < channels.length; ci++) {
    const ch = channels[ci];
    const responseValues = input.curveResponses[ci] || [];
    const isCurve = ch.shape === 'curve' && ch.axis;
    const nPoints = isCurve ? ch.axis!.points.length : 1;

    const channelRowIndices: number[] = [];

    for (let pi = 0; pi < nPoints; pi++) {
      const expandedId = isCurve ? `${ch.id}@${pi + 1}` : ch.id;
      expandedChannels.push(expandedId);
      const rowIdx = expandedChannels.length - 1;
      channelIndexMap.push(ci);
      channelRowIndices.push(rowIdx);

      const row: number[] = [];
      for (const analyte of analytes) {
        let sens = 0;
        if (isCurve) {
          // Curve channel: response at this operating point.
          // For Beer-Lambert: response = ε(λ)·l·c → sensitivity = ε(λ)·l
          // For resistive: response = Rs/R0(T) = a·C^b → local sensitivity = a·b·C^(b-1)
          // We approximate using the response value as relative sensitivity.
          const pointVal = responseValues[pi] ?? 0;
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
    analytes,
    matrix: expandedMatrix,
    snr,
    nuisanceMeasured: nuisanceMeasured ? true : false,
    channelIndexMap,
    channelRowMap,
  };
}
