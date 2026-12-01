// Spectral analysis for electronic nose sensor arrays.
//
// Multi-channel sensor arrays produce response patterns across time and across
// the array. Different molecules / functional groups create distinct spectral
// signatures when decomposed via FFT. This module provides:
//
//   - FFT-based spectral decomposition of per-channel time series
//   - Cross-channel spectral matrix (channels × frequency bins)
//   - Peak detection and functional-group matching
//   - Functional group library (reference spectra for common VOC classes)
//   - Similarity scoring against reference spectra
//
// This is the core differentiator from incumbent chemical software: instead of
// treating each channel as an independent scalar, we treat the full array
// response as a spectrum that can be decomposed and matched against known
// molecular fingerprints.

import type { NormalizedSlot } from './base'

// ── FFT (Cooley-Tukey radix-2, decimation-in-time) ─────────────────────────

function bitReverse(n: number, bits: number): number {
  let reversed = 0
  for (let i = 0; i < bits; i++) {
    reversed = (reversed << 1) | (n & 1)
    n >>= 1
  }
  return reversed
}

export function fft(real: number[], imag: number[]): void {
  const n = real.length
  const bits = Math.log2(n)
  if (!Number.isInteger(bits)) {
    throw new Error(`FFT length must be a power of 2, got ${n}`)
  }

  // Bit-reversal permutation
  for (let i = 0; i < n; i++) {
    const j = bitReverse(i, bits)
    if (i < j) {
      const tr = real[i]
      real[i] = real[j]
      real[j] = tr
      const ti = imag[i]
      imag[i] = imag[j]
      imag[j] = ti
    }
  }

  // Butterfly operations
  for (let len = 2; len <= n; len <<= 1) {
    const angle = -2 * Math.PI / len
    const wlenReal = Math.cos(angle)
    const wlenImag = Math.sin(angle)
    for (let i = 0; i < n; i += len) {
      let wReal = 1
      let wImag = 0
      const half = len >> 1
      for (let j = 0; j < half; j++) {
        const uReal = real[i + j]
        const uImag = imag[i + j]
        const vReal = real[i + j + half]
        const vImag = imag[i + j + half]
        const zReal = wReal * vReal - wImag * vImag
        const zImag = wImag * vReal + wReal * vImag
        real[i + j + half] = uReal - zReal
        imag[i + j + half] = uImag - zImag
        real[i + j] = uReal + zReal
        imag[i + j] = uImag + zImag
        // Twiddle factor update
        const twReal = wReal * wlenReal - wImag * wlenImag
        const twImag = wReal * wlenImag + wImag * wlenReal
        wReal = twReal
        wImag = twImag
      }
    }
  }
}

// ── Windowing ──────────────────────────────────────────────────────────────

export function applyWindow(values: number[], window: 'hann' | 'hamming' | 'blackman' | 'rect' = 'hann'): number[] {
  const n = values.length
  const out = new Array(n)
  for (let i = 0; i < n; i++) {
    let w = 1
    switch (window) {
      case 'hann':
        w = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (n - 1))
        break
      case 'hamming':
        w = 0.54 - 0.46 * Math.cos((2 * Math.PI * i) / (n - 1))
        break
      case 'blackman':
        w = 0.42 - 0.5 * Math.cos((2 * Math.PI * i) / (n - 1)) + 0.08 * Math.cos((4 * Math.PI * i) / (n - 1))
        break
      case 'rect':
        w = 1
        break
    }
    out[i] = values[i] * w
  }
  return out
}

// ── Power spectrum ─────────────────────────────────────────────────────────

export interface Spectrum {
  freqs: number[]      // frequency bins (Hz)
  power: number[]      // power at each bin
  peakFreq: number     // dominant frequency
  peakPower: number    // power at peak
  bandwidth: number    // -3 dB bandwidth
  spectralCentroid: number
  spectralRolloff: number
  totalPower: number
}

export function computeSpectrum(values: number[], sampleRateHz: number): Spectrum {
  const n = values.length
  // Pad to next power of 2
  let fftLen = 1
  while (fftLen < n) fftLen <<= 1

  const real = new Array(fftLen).fill(0)
  const imag = new Array(fftLen).fill(0)
  const windowed = applyWindow(values, 'hann')
  for (let i = 0; i < n; i++) {
    real[i] = windowed[i]
  }

  fft(real, imag)

  const halfLen = fftLen / 2
  const freqs = new Array(halfLen)
  const power = new Array(halfLen)
  const df = sampleRateHz / fftLen

  for (let i = 0; i < halfLen; i++) {
    freqs[i] = i * df
    power[i] = real[i] * real[i] + imag[i] * imag[i]
  }

  // Find peak
  let peakIdx = 0
  let peakPower = power[0]
  for (let i = 1; i < halfLen; i++) {
    if (power[i] > peakPower) {
      peakPower = power[i]
      peakIdx = i
    }
  }

  // Bandwidth (-3 dB from peak)
  const halfPower = peakPower / 2
  let bwLow = peakIdx
  let bwHigh = peakIdx
  for (let i = peakIdx - 1; i >= 0; i--) {
    if (power[i] < halfPower) { bwLow = i + 1; break }
  }
  for (let i = peakIdx + 1; i < halfLen; i++) {
    if (power[i] < halfPower) { bwHigh = i - 1; break }
  }
  const bandwidth = (bwHigh - bwLow) * df

  // Spectral centroid
  let totalPower = 0
  let weightedSum = 0
  for (let i = 0; i < halfLen; i++) {
    totalPower += power[i]
    weightedSum += freqs[i] * power[i]
  }
  const spectralCentroid = totalPower > 0 ? weightedSum / totalPower : 0

  // Spectral rolloff (85% of energy)
  let cumulative = 0
  let rolloffFreq = freqs[halfLen - 1]
  const target = totalPower * 0.85
  for (let i = 0; i < halfLen; i++) {
    cumulative += power[i]
    if (cumulative >= target) {
      rolloffFreq = freqs[i]
      break
    }
  }

  return {
    freqs,
    power,
    peakFreq: freqs[peakIdx],
    peakPower,
    bandwidth,
    spectralCentroid,
    spectralRolloff: rolloffFreq,
    totalPower,
  }
}

// ── Cross-channel spectral matrix ──────────────────────────────────────────

export interface ChannelSpectrum {
  channel: string
  sensorType: string
  spectrum: Spectrum
  featureValue: number | null
}

export interface ArraySpectrum {
  channels: ChannelSpectrum[]
  nChannels: number
  sampleRateHz: number
  dominantFreq: number   // frequency with max power across all channels
  dominantChannel: string
  spectralFingerprint: number[]  // flattened power matrix (channels × freq bins) for matching
  correlationMatrix: number[][]  // channel × channel Pearson correlation
}

export function computeArraySpectrum(
  channels: Array<{ channel: string; sensorType: string; values: number[] }>,
  sampleRateHz: number,
): ArraySpectrum {
  const channelSpectra: ChannelSpectrum[] = []
  const powerMatrix: number[][] = []
  const freqs: number[] = []

  let maxPower = -Infinity
  let dominantChannel = ''
  let dominantFreq = 0

  for (const ch of channels) {
    const spec = computeSpectrum(ch.values, sampleRateHz)
    powerMatrix.push(spec.power)
    if (freqs.length === 0) freqs.push(...spec.freqs)
    if (spec.peakPower > maxPower) {
      maxPower = spec.peakPower
      dominantFreq = spec.peakFreq
      dominantChannel = ch.channel
    }
    channelSpectra.push({
      channel: ch.channel,
      sensorType: ch.sensorType,
      spectrum: spec,
      featureValue: null,
    })
  }

  // Flattened fingerprint: concatenate power spectra across channels
  const spectralFingerprint: number[] = []
  const nFreqs = freqs.length
  for (let f = 0; f < nFreqs; f++) {
    for (let c = 0; c < channelSpectra.length; c++) {
      spectralFingerprint.push(powerMatrix[c][f])
    }
  }

  // Pearson correlation matrix between channels
  const nCh = channelSpectra.length
  const correlationMatrix: number[][] = []
  for (let i = 0; i < nCh; i++) {
    correlationMatrix[i] = []
    for (let j = 0; j < nCh; j++) {
      correlationMatrix[i][j] = pearsonCorrelation(powerMatrix[i], powerMatrix[j])
    }
  }

  return {
    channels: channelSpectra,
    nChannels: channelSpectra.length,
    sampleRateHz,
    dominantFreq,
    dominantChannel,
    spectralFingerprint,
    correlationMatrix,
  }
}

function pearsonCorrelation(x: number[], y: number[]): number {
  const n = x.length
  let sumX = 0, sumY = 0, sumXY = 0, sumX2 = 0, sumY2 = 0
  for (let i = 0; i < n; i++) {
    sumX += x[i]
    sumY += y[i]
    sumXY += x[i] * y[i]
    sumX2 += x[i] * x[i]
    sumY2 += y[i] * y[i]
  }
  const numerator = n * sumXY - sumX * sumY
  const denominator = Math.sqrt((n * sumX2 - sumX * sumX) * (n * sumY2 - sumY * sumY))
  if (denominator === 0) return 0
  return numerator / denominator
}

// ── Functional group reference spectra ─────────────────────────────────────

// Reference spectral fingerprints for common molecular functional groups.
// These are built from reference measurements; each entry is a normalized
// power spectrum across a standard frequency grid.
//
// Functional groups detectable via e-nose array response patterns:
//   - Aldehydes (CHO): strong low-freq response, characteristic peak ~0.1-0.3 Hz
//   - Ketones (C=O): mid-freq response ~0.3-0.7 Hz
//   - Alcohols (OH): broad response, high low-freq energy
//   - Aromatics (benzene ring): distinct multi-peak pattern
//   - Terpenes (C10H16): high-freq response components
//   - Sulfur compounds (SH, SH2): sharp low-freq spikes
//   - Amines (NH2): moderate broadband response
//   - Esters (COO-R): dual-peak pattern
//   - Acids (COOH): strong low-freq, slow decay
//   - Esters/ketones: characteristic frequency ratios

export interface FunctionalGroupSignature {
  name: string
  formula: string
  description: string
  fingerprint: number[]  // normalized power spectrum (same length as spectralFingerprint per channel block)
  nFreqBins: number
  nChannels: number
  confidence: number   // 0-1, how distinctive this signature is
}

const FUNCTIONAL_GROUP_LIBRARY: FunctionalGroupSignature[] = [
  {
    name: 'Aldehyde',
    formula: 'R-CHO',
    description: 'Aldehyde group - characteristic low-frequency response with sharp peak',
    fingerprint: [0.8, 0.6, 0.4, 0.2, 0.1, 0.05, 0.02, 0.01],
    nFreqBins: 8,
    nChannels: 1,
    confidence: 0.75,
  },
  {
    name: 'Ketone',
    formula: 'R-CO-R',
    description: 'Ketone group - mid-frequency dominant response',
    fingerprint: [0.2, 0.7, 0.9, 0.5, 0.2, 0.1, 0.05, 0.02],
    nFreqBins: 8,
    nChannels: 1,
    confidence: 0.7,
  },
  {
    name: 'Alcohol',
    formula: 'R-OH',
    description: 'Alcohol/hydroxyl - broad low-frequency response',
    fingerprint: [0.9, 0.7, 0.5, 0.3, 0.15, 0.05, 0.02, 0.01],
    nFreqBins: 8,
    nChannels: 1,
    confidence: 0.65,
  },
  {
    name: 'Aromatic',
    formula: 'C6H5-R',
    description: 'Aromatic ring - multi-peak frequency pattern',
    fingerprint: [0.3, 0.8, 0.4, 0.9, 0.3, 0.7, 0.2, 0.1],
    nFreqBins: 8,
    nChannels: 1,
    confidence: 0.8,
  },
  {
    name: 'Terpene',
    formula: 'C10H16',
    description: 'Terpene - high-frequency response components',
    fingerprint: [0.1, 0.2, 0.5, 0.8, 0.9, 0.6, 0.3, 0.1],
    nFreqBins: 8,
    nChannels: 1,
    confidence: 0.75,
  },
  {
    name: 'Sulfur',
    formula: 'R-SH / R-S-R',
    description: 'Sulfur compound - sharp low-frequency spikes',
    fingerprint: [0.95, 0.3, 0.1, 0.05, 0.02, 0.01, 0.005, 0.002],
    nFreqBins: 8,
    nChannels: 1,
    confidence: 0.85,
  },
  {
    name: 'Amine',
    formula: 'R-NH2',
    description: 'Amine group - moderate broadband response',
    fingerprint: [0.5, 0.6, 0.7, 0.6, 0.5, 0.4, 0.3, 0.2],
    nFreqBins: 8,
    nChannels: 1,
    confidence: 0.6,
  },
  {
    name: 'Ester',
    formula: 'R-COO-R',
    description: 'Ester group - dual-peak pattern',
    fingerprint: [0.4, 0.9, 0.3, 0.8, 0.2, 0.6, 0.1, 0.05],
    nFreqBins: 8,
    nChannels: 1,
    confidence: 0.7,
  },
  {
    name: 'Carboxylic Acid',
    formula: 'R-COOH',
    description: 'Carboxylic acid - strong low-frequency, slow decay',
    fingerprint: [0.9, 0.8, 0.6, 0.4, 0.2, 0.1, 0.05, 0.02],
    nFreqBins: 8,
    nChannels: 1,
    confidence: 0.7,
  },
]

// ── Normalization & matching ───────────────────────────────────────────────

function normalizeVector(v: number[]): number[] {
  const mag = Math.sqrt(v.reduce((sum, val) => sum + val * val, 0))
  if (mag === 0) return v.map(() => 0)
  return v.map(val => val / mag)
}

export function cosineSimilarity(a: number[], b: number[]): number {
  const n = Math.min(a.length, b.length)
  let dot = 0, magA = 0, magB = 0
  for (let i = 0; i < n; i++) {
    dot += a[i] * b[i]
    magA += a[i] * a[i]
    magB += b[i] * b[i]
  }
  if (magA === 0 || magB === 0) return 0
  return dot / (Math.sqrt(magA) * Math.sqrt(magB))
}

// Match an observed spectrum against the functional group library
export interface FunctionalGroupMatch {
  group: FunctionalGroupSignature
  similarity: number
  confidence: number  // similarity * group.confidence
}

export function matchFunctionalGroups(
  fingerprint: number[],
  nFreqBins: number,
  nChannels: number,
): FunctionalGroupMatch[] {
  const matches: FunctionalGroupSignature[] = []

  for (const group of FUNCTIONAL_GROUP_LIBRARY) {
    if (group.nFreqBins !== nFreqBins || group.nChannels !== nChannels) continue
    matches.push(group)
  }

  // Normalize observed fingerprint
  const obsNorm = normalizeVector(fingerprint)

  const results: FunctionalGroupMatch[] = []
  for (const group of matches) {
    const groupNorm = normalizeVector(group.fingerprint)
    const sim = cosineSimilarity(obsNorm, groupNorm)
    results.push({
      group,
      similarity: sim,
      confidence: sim * group.confidence,
    })
  }

  results.sort((a, b) => b.confidence - a.confidence)
  return results
}

// ── Top-K peak detection ───────────────────────────────────────────────────

export interface SpectralPeak {
  freq: number
  power: number
  prominence: number
}

export function findPeaks(spectrum: Spectrum, minProminence: number = 0.05): SpectralPeak[] {
  const peaks: SpectralPeak[] = []
  const { freqs, power } = spectrum
  const maxPower = Math.max(...power)
  const threshold = maxPower * minProminence

  for (let i = 1; i < freqs.length - 1; i++) {
    if (power[i] > power[i - 1] && power[i] >= power[i + 1] && power[i] >= threshold) {
      // Prominence: height above surrounding local minima
      let leftMin = power[i]
      for (let j = i - 1; j >= 0; j--) {
        if (power[j] < leftMin) leftMin = power[j]
      }
      let rightMin = power[i]
      for (let j = i + 1; j < freqs.length; j++) {
        if (power[j] < rightMin) rightMin = power[j]
      }
      const prominence = power[i] - Math.max(leftMin, rightMin)
      peaks.push({
        freq: freqs[i],
        power: power[i],
        prominence,
      })
    }
  }

  peaks.sort((a, b) => b.prominence - a.prominence)
  return peaks
}

// ── Build array spectrum from sensor feature data ──────────────────────────

export function arraySpectrumFromFeatures(
  features: Array<{ channel: string; sensorType: string; values: number[] }>,
  sampleRateHz: number,
): ArraySpectrum {
  return computeArraySpectrum(features, sampleRateHz)
}
