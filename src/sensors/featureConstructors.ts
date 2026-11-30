// Feature construction per sensing modality.
//
// Each sensor family exposes its native feature and derived features users can
// construct from it. Mirrors the opensmell-js SDK feature extractors but
// operates on live NormalizedSlot data from the ingestion pipeline.
//
// Feature domains:
//   resistive   -> ΔR/R₀   (MOX, Polymer, SolidElectrolyte)
//   concentration -> ΔC   (NDIR, PID, Electrochemical, Galvanic, CatalyticBead)
//   frequency   -> Δf    (QCM, SAW, Cantilever, piezo)
//   ph          -> ΔpH   (pH_ISFET)
//   mems        -> Δindex (MEMS)
//   env         -> raw   (Env_TRH temperature/humidity)
//   raw         -> raw ADC (other/unknown)

import {
  BaseSensorType,
  type CalibrationData,
  type NormalizedSlot,
  type SensorType,
} from './base'

export type FeatureKind =
  | 'resistive'
  | 'concentration'
  | 'frequency'
  | 'ph'
  | 'mems'
  | 'env'
  | 'raw'

export interface FeatureKinetic {
  peak: number | null
  direction: 1 | -1 | 0
  riseTimeMs: number | null
  decayTimeMs: number | null
  auc: number | null
  endpointDelta: number | null
  saturationIndex: number | null
}

export interface SensorFeature {
  channel: string
  sensorType: SensorType
  featureKind: FeatureKind
  featureUnit: string
  rawValue: number | null
  featureValue: number | null
  baseline: number | null
  quality: 'ok' | 'warming' | 'dead' | 'saturated' | 'uncalibrated'
  kinetic: FeatureKinetic
}

// ── Helpers ──────────────────────────────────────────────────────────────

function firstCrossTime(values: number[], times: number[], threshold: number): number | undefined {
  for (let i = 0; i < values.length; i++) {
    if (values[i]! >= threshold) return times[i]
  }
  return undefined
}

function argmaxAbs(values: number[]): number {
  let best = 0
  for (let i = 1; i < values.length; i++) {
    if (Math.abs(values[i]!) > Math.abs(values[best]!)) best = i
  }
  return best
}

function kineticFromNorm(
  norm: number[],
  times: number[],
  baseline: number | null,
): FeatureKinetic {
  const finite = norm.filter((v) => Number.isFinite(v))
  if (finite.length === 0) {
    return { peak: null, direction: 0, riseTimeMs: null, decayTimeMs: null, auc: null, endpointDelta: null, saturationIndex: null }
  }

  let maxVal = finite[0]!
  let minVal = finite[0]!
  for (const v of finite) {
    if (v > maxVal) maxVal = v
    if (v < minVal) minVal = v
  }
  const peak = Math.abs(maxVal) >= Math.abs(minVal) ? maxVal : minVal
  const direction = (peak >= 0 ? 1 : -1) as 1 | -1 | 0
  const relativeAmplitude = Math.abs(peak)

  const span = maxVal - minVal
  let riseTimeMs: number | null = null
  if (span !== 0) {
    const t10 = firstCrossTime(norm, times, minVal + 0.1 * span)
    const t90 = firstCrossTime(norm, times, minVal + 0.9 * span)
    if (t10 !== undefined && t90 !== undefined) riseTimeMs = t90 - t10
  }

  let auc = 0
  let prev = norm[0]!
  for (let i = 1; i < norm.length; i++) {
    const dt = times[i]! - times[i - 1]!
    if (dt > 0) auc += (norm[i]! + prev) * dt * 0.5
    prev = norm[i]!
  }

  const peakIdx = argmaxAbs(norm)
  let decayTimeMs: number | null = null
  if (norm.length - peakIdx > 2 && peak !== 0) {
    const pk = peak!
    const nearPeak = pk >= 0 ? (v: number) => v >= 0.9 * pk : (v: number) => v <= 0.9 * pk
    const nearBaseline = pk >= 0 ? (v: number) => v <= 0.1 * pk : (v: number) => v >= 0.1 * pk
    let si = -1
    for (let i = peakIdx; i < norm.length; i++) {
      if (nearPeak(norm[i]!)) { si = i; break }
    }
    if (si >= 0) {
      for (let i = si; i < norm.length; i++) {
        if (nearBaseline(norm[i]!)) { decayTimeMs = times[i]! - times[peakIdx]!; break }
      }
    }
  }

  const endpointDelta = norm[norm.length - 1]! - (baseline ?? 0)

  // Saturation: response vs noise floor in first N samples
  let saturationIndex = 0
  const n = Math.min(finite.length, 20)
  if (n >= 5) {
    const noiseFloor = Math.sqrt(
      finite.slice(0, n).reduce((sum, v) => sum + (v - baseline!) ** 2, 0) / n
    ) || 1e-6
    if (relativeAmplitude >= noiseFloor * 2) {
      saturationIndex = Math.min(1, relativeAmplitude / (relativeAmplitude + noiseFloor * 10))
    }
  }

  return { peak, direction, riseTimeMs, decayTimeMs, auc, endpointDelta, saturationIndex }
}

function samplesFromSlot(slot: NormalizedSlot): { values: number[]; times: number[] } | null {
  const samples = slot.readings.samples
  if (!samples || samples.length === 0) return null
  const values = samples.map((s) => s.v)
  const times = samples.map((s) => s.t_ms)
  return { values, times }
}

// ── Resistive (MOX, Polymer, SolidElectrolyte) ─────────────────────────

export function constructResistiveFeature(slot: NormalizedSlot): SensorFeature {
  const cal = slot.calibration
  const r0 = cal?.r0_ohm ?? null
  const loadR = cal?.load_resistor_ohm ?? null
  const av = slot.readings.analogVolts

  let featureValue: number | null = null
  if (av !== null && r0 !== null && loadR !== null && r0 > 0 && loadR > 0) {
    const vcc = 5.0
    const nodeV = av / 2.0
    if (nodeV >= 0 && nodeV < vcc) {
      const rs = (nodeV / (vcc - nodeV)) * loadR
      featureValue = (rs - r0) / r0
    }
  } else if (av !== null && r0 !== null && loadR !== null) {
    featureValue = (av - r0) / r0
  } else if (slot.readings.ppm !== null) {
    featureValue = slot.readings.ppm
  }

  const quality: SensorFeature['quality'] =
    slot.state === 'warming' ? 'warming'
    : slot.state === 'fault' ? 'dead'
    : featureValue === null ? 'uncalibrated'
    : 'ok'

  const sampled = samplesFromSlot(slot)
  const kinetic: FeatureKinetic = sampled
    ? kineticFromNorm(
        sampled.values.map((v) => {
          const nodeV = v / 2.0
          const rs = (nodeV / (5.0 - nodeV)) * (loadR ?? 1)
          return (rs - (r0 ?? 0)) / (r0 ?? 1)
        }),
        sampled.times,
        r0,
      )
    : { peak: null, direction: 0, riseTimeMs: null, decayTimeMs: null, auc: null, endpointDelta: null, saturationIndex: null }

  return {
    channel: `ch${slot.index}`,
    sensorType: slot.type,
    featureKind: 'resistive',
    featureUnit: 'ΔR/R₀',
    rawValue: av,
    featureValue,
    baseline: r0,
    quality,
    kinetic,
  }
}

// ── Concentration (NDIR, PID, Electrochemical, Galvanic, CatalyticBead) ─

export function constructConcentrationFeature(slot: NormalizedSlot): SensorFeature {
  const cal = slot.calibration
  const av = slot.readings.analogVolts
  const currentUa = slot.readings.currentUa

  let featureValue: number | null = null
  let baseline: number | null = null

  if (currentUa !== null && cal?.sensitivity_nA_per_ppm != null && cal.sensitivity_nA_per_ppm !== 0) {
    featureValue = currentUa / cal.sensitivity_nA_per_ppm - (cal.zero_offset_ua ?? 0) / cal.sensitivity_nA_per_ppm
    baseline = 0
  } else if (av !== null && cal?.offset != null && cal.scale != null && cal.scale !== 0) {
    featureValue = (av - cal.offset) / cal.scale
    baseline = 0
  } else if (slot.readings.ppm !== null) {
    featureValue = slot.readings.ppm
    baseline = 0
  }

  const quality: SensorFeature['quality'] =
    slot.state === 'warming' ? 'warming'
    : slot.state === 'fault' ? 'dead'
    : featureValue === null ? 'uncalibrated'
    : 'ok'

  const sampled = samplesFromSlot(slot)
  const kinetic: FeatureKinetic = sampled
    ? kineticFromNorm(
        sampled.values,
        sampled.times,
        baseline,
      )
    : { peak: null, direction: 0, riseTimeMs: null, decayTimeMs: null, auc: null, endpointDelta: null, saturationIndex: null }

  return {
    channel: `ch${slot.index}`,
    sensorType: slot.type,
    featureKind: 'concentration',
    featureUnit: cal?.sensitivity_nA_per_ppm ? 'ppb' : 'ppm',
    rawValue: av,
    featureValue,
    baseline,
    quality,
    kinetic,
  }
}

// ── Frequency (QCM, SAW, Cantilever, piezo) ─────────────────────────────

export function constructFrequencyFeature(slot: NormalizedSlot): SensorFeature {
  const cal = slot.calibration
  const f0 = cal?.baseline_frequency_hz ?? null
  const f = slot.readings.frequencyHz

  let featureValue: number | null = null
  if (f !== null && f0 !== null) {
    featureValue = f - f0
  } else if (f !== null) {
    featureValue = f
  }

  const quality: SensorFeature['quality'] =
    slot.state === 'warming' ? 'warming'
    : slot.state === 'fault' ? 'dead'
    : featureValue === null ? 'uncalibrated'
    : 'ok'

  const sampled = samplesFromSlot(slot)
  const kinetic: FeatureKinetic = sampled
    ? kineticFromNorm(
        sampled.values,
        sampled.times,
        f0,
      )
    : { peak: null, direction: 0, riseTimeMs: null, decayTimeMs: null, auc: null, endpointDelta: null, saturationIndex: null }

  return {
    channel: `ch${slot.index}`,
    sensorType: slot.type,
    featureKind: 'frequency',
    featureUnit: 'Hz',
    rawValue: f,
    featureValue,
    baseline: f0,
    quality,
    kinetic,
  }
}

// ── pH (pH_ISFET) ───────────────────────────────────────────────────────

export function constructPhFeature(slot: NormalizedSlot): SensorFeature {
  const cal = slot.calibration
  const ph = slot.readings.ph

  let featureValue: number | null = null
  let baseline: number | null = null

  if (ph !== null && cal?.ph_offset_mv != null && cal?.ph_slope_mv_per_ph != null && cal.ph_slope_mv_per_ph !== 0) {
    featureValue = (ph - cal.ph_offset_mv) / cal.ph_slope_mv_per_ph
    baseline = 7.0
  } else if (ph !== null) {
    featureValue = ph
    baseline = 7.0
  }

  const quality: SensorFeature['quality'] =
    slot.state === 'warming' ? 'warming'
    : slot.state === 'fault' ? 'dead'
    : featureValue === null ? 'uncalibrated'
    : 'ok'

  const sampled = samplesFromSlot(slot)
  const kinetic: FeatureKinetic = sampled
    ? kineticFromNorm(
        sampled.values,
        sampled.times,
        baseline,
      )
    : { peak: null, direction: 0, riseTimeMs: null, decayTimeMs: null, auc: null, endpointDelta: null, saturationIndex: null }

  return {
    channel: `ch${slot.index}`,
    sensorType: slot.type,
    featureKind: 'ph',
    featureUnit: 'pH',
    rawValue: ph,
    featureValue,
    baseline,
    quality,
    kinetic,
  }
}

// ── MEMS ────────────────────────────────────────────────────────────────

export function constructMemsFeature(slot: NormalizedSlot): SensorFeature {
  const cal = slot.calibration
  const index = slot.readings.index ?? slot.readings.analogVolts

  let featureValue: number | null = null
  let baseline: number | null = null

  const scale = cal?.scale
  const offset = cal?.offset
  if (index !== null && scale != null && scale !== 0 && offset != null) {
    featureValue = (index - offset) / scale
    baseline = offset / scale
  } else if (index !== null) {
    featureValue = index
    baseline = 0
  }

  const quality: SensorFeature['quality'] =
    slot.state === 'warming' ? 'warming'
    : slot.state === 'fault' ? 'dead'
    : featureValue === null ? 'uncalibrated'
    : 'ok'

  const sampled = samplesFromSlot(slot)
  const kinetic: FeatureKinetic = sampled
    ? kineticFromNorm(
        sampled.values,
        sampled.times,
        baseline,
      )
    : { peak: null, direction: 0, riseTimeMs: null, decayTimeMs: null, auc: null, endpointDelta: null, saturationIndex: null }

  return {
    channel: `ch${slot.index}`,
    sensorType: slot.type,
    featureKind: 'mems',
    featureUnit: 'index',
    rawValue: index,
    featureValue,
    baseline,
    quality,
    kinetic,
  }
}

// ── Env_TRH ─────────────────────────────────────────────────────────────

export function constructEnvFeature(slot: NormalizedSlot): SensorFeature {
  const av = slot.readings.analogVolts
  const ppm = slot.readings.ppm

  let featureValue: number | null = null
  if (ppm !== null) {
    featureValue = ppm
  } else if (av !== null) {
    featureValue = av
  }

  const quality: SensorFeature['quality'] =
    slot.state === 'warming' ? 'warming'
    : slot.state === 'fault' ? 'dead'
    : featureValue === null ? 'uncalibrated'
    : 'ok'

  return {
    channel: `ch${slot.index}`,
    sensorType: slot.type,
    featureKind: 'env',
    featureUnit: slot.readings.unit || 'raw',
    rawValue: av,
    featureValue,
    baseline: null,
    quality,
    kinetic: { peak: null, direction: 0, riseTimeMs: null, decayTimeMs: null, auc: null, endpointDelta: null, saturationIndex: null },
  }
}

// ── Raw (other / unknown) ───────────────────────────────────────────────

export function constructRawFeature(slot: NormalizedSlot): SensorFeature {
  const av = slot.readings.analogVolts

  return {
    channel: `ch${slot.index}`,
    sensorType: slot.type,
    featureKind: 'raw',
    featureUnit: slot.readings.unit || 'raw',
    rawValue: av,
    featureValue: av,
    baseline: null,
    quality: slot.state === 'warming' ? 'warming' : slot.state === 'fault' ? 'dead' : 'ok',
    kinetic: { peak: null, direction: 0, riseTimeMs: null, decayTimeMs: null, auc: null, endpointDelta: null, saturationIndex: null },
  }
}

// ── Dispatch ─────────────────────────────────────────────────────────────

const RESISTIVE_TYPES: Set<SensorType> = new Set(['MOX', 'Polymer', 'SolidElectrolyte'] as SensorType[])
const CONCENTRATION_TYPES: Set<SensorType> = new Set(['NDIR', 'PAS', 'PID', 'Electrochemical', 'Galvanic', 'CatalyticBead'] as SensorType[])
const FREQUENCY_TYPES: Set<SensorType> = new Set(['QCM', 'SAW', 'Cantilever', 'piezo'] as SensorType[])
const PH_TYPES: Set<SensorType> = new Set<SensorType>(['pH_ISFET'])
const MEMS_TYPES: Set<SensorType> = new Set<SensorType>(['MEMS'])
const ENV_TYPES: Set<SensorType> = new Set<SensorType>(['Env_TRH'])

export function constructFeature(slot: NormalizedSlot): SensorFeature {
  if (RESISTIVE_TYPES.has(slot.type)) return constructResistiveFeature(slot)
  if (CONCENTRATION_TYPES.has(slot.type)) return constructConcentrationFeature(slot)
  if (FREQUENCY_TYPES.has(slot.type)) return constructFrequencyFeature(slot)
  if (PH_TYPES.has(slot.type)) return constructPhFeature(slot)
  if (MEMS_TYPES.has(slot.type)) return constructMemsFeature(slot)
  if (ENV_TYPES.has(slot.type)) return constructEnvFeature(slot)
  return constructRawFeature(slot)
}
