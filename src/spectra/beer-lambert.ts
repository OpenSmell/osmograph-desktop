// Spectra module — Beer-Lambert / Bouguer substrate.
//
// Vector responses, absorbance conversion, path length, Beer-Lambert fitting,
// band selection. Temperature-modulated MOX and IR bands are the same object:
// a response curve to be inverted.
//
// Extends the existing FFT spectral analysis (src/sensors/spectral.ts) with
// absorbance-domain physics.

import type { Channel, PhysicalModel } from '../invariant/spec';
import { InvariantViolation } from '../invariant/spec';

// ── Absorbance conversion ─────────────────────────────────────────────────

/** Convert intensity (I) to absorbance: A = -log10(I / I0). I0 is the
 *  reference (blank/intensity without analyte). */
export function intensityToAbsorbance(intensity: number, reference: number): number {
  if (intensity <= 0 || reference <= 0) {
    throw new Error('Intensity and reference must be positive for absorbance conversion.');
  }
  return -Math.log10(intensity / reference);
}

/** Convert absorbance back to intensity: I = I0 * 10^(-A). */
export function absorbanceToIntensity(absorbance: number, reference: number): number {
  if (reference <= 0) throw new Error('Reference intensity must be positive.');
  return reference * Math.pow(10, -absorbance);
}

// ── Beer-Lambert law ──────────────────────────────────────────────────────

// A = ε · c · l  (absorbance = molar absorptivity × concentration × path length)

export interface BeerLambertFit {
  analyte: string;
  molarAbsorptivity: number;   // ε, L/(mol·cm)
  pathLengthCm: number;        // l
  rSquared: number;
  residuals: number[];
  // Predicted absorbance at concentration c: A = ε·c·l
  predictAbsorbance: (concentrationMolPerL: number) => number;
  // Inverted: concentration from absorbance: c = A / (ε·l)
  predictConcentration: (absorbance: number) => number;
}

/** Fit Beer-Lambert law from (concentration, absorbance) pairs.
 *  Returns a fit that can predict absorbance → concentration. */
export function fitBeerLambert(
  analyte: string,
  pathLengthCm: number,
  pairs: Array<{ concentrationMolPerL: number; absorbance: number }>,
): BeerLambertFit {
  if (pathLengthCm <= 0) throw new Error('Path length must be positive.');
  if (pairs.length < 2) throw new Error('Need at least 2 pairs to fit Beer-Lambert.');

  // Linear fit through origin: A = ε·l·c  →  slope = ε·l
  // Use least squares: slope = Σ(c·A) / Σ(c²)
  let sumCA = 0, sumC2 = 0;
  for (const p of pairs) {
    sumCA += p.concentrationMolPerL * p.absorbance;
    sumC2 += p.concentrationMolPerL * p.concentrationMolPerL;
  }
  if (sumC2 <= 0) throw new Error('Concentrations must be non-zero.');
  const slope = sumCA / sumC2;  // ε · l
  const molarAbsorptivity = slope / pathLengthCm;  // ε

  // R²
  const meanA = pairs.reduce((s, p) => s + p.absorbance, 0) / pairs.length;
  let ssTot = 0, ssRes = 0;
  for (const p of pairs) {
    const pred = molarAbsorptivity * p.concentrationMolPerL * pathLengthCm;
    ssTot += (p.absorbance - meanA) ** 2;
    ssRes += (p.absorbance - pred) ** 2;
  }
  const rSquared = ssTot > 0 ? 1 - ssRes / ssTot : 0;

  const residuals = pairs.map(p => {
    const pred = molarAbsorptivity * p.concentrationMolPerL * pathLengthCm;
    return p.absorbance - pred;
  });

  return {
    analyte,
    molarAbsorptivity,
    pathLengthCm,
    rSquared,
    residuals,
    predictAbsorbance: (c) => molarAbsorptivity * c * pathLengthCm,
    predictConcentration: (A) => A / (molarAbsorptivity * pathLengthCm),
  };
}

// ── Band selection ────────────────────────────────────────────────────────

export interface SpectralBand {
  name: string;
  // Wavelength or heater-temperature axis.
  center: number;      // nm or °C
  width: number;       // bandwidth
  unit: 'nm' | '°C';
  // Absorbance at this band for a reference sample.
  absorbance: number | null;
  // Whether this band is selected for the calibration.
  selected: boolean;
}

export interface BandSelection {
  bands: SpectralBand[];
  // Selected bands used for the calibration.
  selectedBands: SpectralBand[];
  // Criterion used for selection (e.g. 'max_absorbance', 'pca', 'pls').
  criterion: string;
}

/** Select bands from a spectrum. Default: pick bands with absorbance above a
 *  threshold. This is the Bouguer/Bλnd substrate — band selection before
 *  inversion. */
export function selectBands(
  spectrum: Array<{ wavelengthNm: number; absorbance: number }>,
  threshold: number = 0.1,
): BandSelection {
  const bands: SpectralBand[] = spectrum.map((s, i) => ({
    name: `band-${i}`,
    center: s.wavelengthNm,
    width: 10, // nm placeholder
    unit: 'nm',
    absorbance: s.absorbance,
    selected: s.absorbance >= threshold,
  }));
  const selected = bands.filter(b => b.selected);
  return {
    bands,
    selectedBands: selected,
    criterion: `absorbance >= ${threshold}`,
  };
}

// ── Curve inversion ───────────────────────────────────────────────────────

// A response curve (over heater temperature, wavelength, or time) is inverted
// to recover concentration. This unifies temperature-modulated MOX and IR bands.

export interface CurveInversion {
  channelId: string;
  physicalModel: PhysicalModel;
  // The fitted model: response → concentration.
  modelType: 'beerLambert' | 'resistive' | 'amperometric' | 'empirical';
  // Invert a measured curve (array of response values) to a concentration.
  invert: (curve: number[]) => { concentration: number; confidence: number };
}

/** Build a curve inversion for a channel. For Beer-Lambert channels this is
 *  the direct absorbance→concentration inversion. For resistive MOX curves,
 *  this is an empirical inversion (no absolute concentration — Invariant 2). */
export function buildCurveInversion(
  channel: Channel,
  calibration: { analyte: string; pathLengthCm?: number; pairs: Array<{ concentration: number; response: number }> },
): CurveInversion {
  if (channel.shape !== 'curve') {
    throw new InvariantViolation(1, `Channel "${channel.id}" is scalar, not a curve. Curve inversion requires shape === 'curve'.`);
  }

  if (channel.physicalModel === 'beerLambert') {
    if (!calibration.pathLengthCm) {
      throw new Error('Beer-Lambert inversion requires a path length.');
    }
    const pairs = calibration.pairs.map(p => ({
      concentrationMolPerL: p.concentration,
      absorbance: p.response, // assume response is already absorbance
    }));
    const fit = fitBeerLambert(calibration.analyte, calibration.pathLengthCm, pairs);
    return {
      channelId: channel.id,
      physicalModel: channel.physicalModel,
      modelType: 'beerLambert',
      invert: (curve: number[]) => {
        // Use mean absorbance across the curve.
        const meanA = curve.reduce((s, v) => s + v, 0) / curve.length;
        const conc = fit.predictConcentration(meanA);
        return { concentration: conc, confidence: fit.rSquared };
      },
    };
  }

  // Resistive / amperometric / empirical: no absolute concentration.
  // Return a relative inversion (change from baseline).
  const baseline = calibration.pairs.reduce((s, p) => s + p.response, 0) / calibration.pairs.length;
  return {
    channelId: channel.id,
    physicalModel: channel.physicalModel,
    modelType: 'empirical',
    invert: (curve: number[]) => {
      const mean = curve.reduce((s, v) => s + v, 0) / curve.length;
      const delta = (mean - baseline) / Math.abs(baseline);
      // Broad channels: confidence is low — no compound id (Invariant 2).
      const confidence = channel.specificity.class === 'broad' ? 0.3 : 0.7;
      return { concentration: delta, confidence };
    },
  };
}
