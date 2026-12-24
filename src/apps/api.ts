// Apps module — session-relative API.
//
// Third-party apps consume intensity, discrimination confidence, and change
// events. Raw resistance is never exposed. After a sensor swap, the app works
// unchanged because the API is session-relative and channel-agnostic.
//
// Invariant 2: broad channels never emit compound identification through this
// API — only change, magnitude, discrimination confidence.
// Invariant 5: every reported number carries a manifest.

import type { Channel, ReproducibilityManifest } from '../invariant/spec';
import { assertCompoundIdAllowed, assertManifest } from '../invariant/spec';
import { channelRegistry } from '../channels/registry';
import { sessionManager } from '../session/session';

// ── Session-relative reading ──────────────────────────────────────────────

export interface SessionReading {
  sessionId: string;
  channelId: string;
  // Session-relative feature value (ΔR/R₀, ΔC, ppm, etc.). Never raw ADC.
  value: number;
  unit: string;
  timestamp: number;
  quality: 'ok' | 'warming' | 'dead' | 'saturated' | 'uncalibrated';
}

export interface ReadingManifest extends ReproducibilityManifest {
  sessionId: string;
  channelId: string;
}

// ── Intensity ─────────────────────────────────────────────────────────────

/** Intensity of a reading: magnitude of deviation from session baseline.
 *  Broad channels: magnitude only. Specific/selective: magnitude toward
 *  target species. Never compound identification. */
export function getIntensity(
  sessionId: string,
  channelId: string,
  value: number,
  baseline: number,
): { intensity: number; manifest: ReadingManifest } {
  const ch = channelRegistry.get(channelId);
  if (!ch) throw new Error(`Channel "${channelId}" is not registered.`);
  const session = sessionManager.get(sessionId);
  if (!session) throw new Error(`Session "${sessionId}" does not exist.`);

  // Session-relative intensity: |value - baseline| / |baseline|.
  const intensity = baseline === 0 ? Math.abs(value) : Math.abs(value - baseline) / Math.abs(baseline);

  const manifest: ReadingManifest = {
    dataset: `session:${sessionId}`,
    datasetHash: hashString(`${sessionId}:${channelId}:${Date.now()}`),
    splitRule: { unit: 'session', rationale: 'Intensity is session-relative; no split applied.' },
    baseline: { sessionId, establishedAt: session.createdAt },
    metric: 'intensity',
    config: { channelId, baseline },
    generatedAt: Date.now(),
    generatedBy: 'osmograph-desktop',
    sessionId,
    channelId,
  };
  assertManifest(manifest, 'intensity');

  return { intensity, manifest };
}

// ── Discrimination confidence ─────────────────────────────────────────────

/** Discrimination confidence: how well the channel set separates this
 *  reading from the session baseline. Closed-set only — no compound id. */
export function getDiscriminationConfidence(
  sessionId: string,
  channelIds: string[],
  reading: number[],
  baseline: number[],
): { confidence: number; manifest: ReadingManifest } {
  for (const cid of channelIds) {
    const ch = channelRegistry.get(cid);
    if (!ch) throw new Error(`Channel "${cid}" is not registered.`);
    // Invariant 2: broad channels contribute to discrimination confidence
    // but never to compound identification.
  }
  const session = sessionManager.get(sessionId);
  if (!session) throw new Error(`Session "${sessionId}" does not exist.`);

  // Cosine distance from baseline → confidence.
  let dot = 0, magR = 0, magB = 0;
  for (let i = 0; i < channelIds.length; i++) {
    dot += reading[i] * baseline[i];
    magR += reading[i] * reading[i];
    magB += baseline[i] * baseline[i];
  }
  const cos = magR === 0 || magB === 0 ? 0 : dot / (Math.sqrt(magR) * Math.sqrt(magB));
  // Confidence = 1 - |cosine similarity| (1 = fully different from baseline).
  const confidence = Math.max(0, Math.min(1, 1 - Math.abs(cos)));

  const manifest: ReadingManifest = {
    dataset: `session:${sessionId}`,
    datasetHash: hashString(`${sessionId}:${channelIds.join(',')}:${Date.now()}`),
    splitRule: { unit: 'session', rationale: 'Discrimination is session-relative closed-set; no train/test split.' },
    baseline: { sessionId, establishedAt: session.createdAt },
    metric: 'discrimination_confidence',
    config: { channelIds, nChannels: channelIds.length },
    generatedAt: Date.now(),
    generatedBy: 'osmograph-desktop',
    sessionId,
    channelId: channelIds.join(','),
  };
  assertManifest(manifest, 'discrimination_confidence');

  return { confidence, manifest };
}

// ── Change events ─────────────────────────────────────────────────────────

export interface ChangeEvent {
  sessionId: string;
  channelId: string;
  start: number;
  end: number | null;
  peak: number;
  severity: 'warning' | 'critical';
  manifest: ReadingManifest;
}

export function detectChangeEvent(
  sessionId: string,
  channelId: string,
  values: number[],
  threshold: number,
): ChangeEvent | null {
  const ch = channelRegistry.get(channelId);
  if (!ch) throw new Error(`Channel "${channelId}" is not registered.`);
  const session = sessionManager.get(sessionId);
  if (!session) throw new Error(`Session "${sessionId}" does not exist.`);

  // Find excursions beyond threshold (session-relative).
  let start: number | null = null;
  let peak = 0;
  for (let i = 0; i < values.length; i++) {
    if (Math.abs(values[i]) > threshold) {
      if (start === null) start = i;
      if (Math.abs(values[i]) > Math.abs(peak)) peak = values[i];
    }
  }
  if (start === null) return null;

  const manifest: ReadingManifest = {
    dataset: `session:${sessionId}`,
    datasetHash: hashString(`${sessionId}:${channelId}:${Date.now()}`),
    splitRule: { unit: 'session', rationale: 'Change event is session-relative; no split applied.' },
    baseline: { sessionId, establishedAt: session.createdAt },
    metric: 'change_event',
    config: { channelId, threshold },
    generatedAt: Date.now(),
    generatedBy: 'osmograph-desktop',
    sessionId,
    channelId,
  };
  assertManifest(manifest, 'change_event');

  return {
    sessionId,
    channelId,
    start,
    end: null, // ongoing until cleared
    peak,
    severity: Math.abs(peak) > threshold * 2 ? 'critical' : 'warning',
    manifest,
  };
}

// ── Compound identification through the app API — REFUSED for broad ───────

/** Attempt compound identification. Broad channels: raises (Invariant 2).
 *  Specific/selective: allowed but returns closed-set label only. */
export function identifyCompound(
  channelId: string,
  reading: number[],
): { label: string | null; confidence: number } {
  const ch = channelRegistry.get(channelId);
  if (!ch) throw new Error(`Channel "${channelId}" is not registered.`);
  assertCompoundIdAllowed(ch.specificity, 'identifyCompound');
  // Closed-set output only — the label must come from the session's validated
  // vocabulary, not free-form.
  return { label: null, confidence: 0 };
}

// ── Sensor swap transparency ──────────────────────────────────────────────

/** After a sensor swap, the app API is unchanged: the same session-relative
 *  calls return the same shape. Raw resistance is never exposed. */
export function assertSensorSwapTransparent(
  oldChannelId: string,
  newChannelId: string,
): { compatible: boolean; reason: string } {
  const oldCh = channelRegistry.get(oldChannelId);
  const newCh = channelRegistry.get(newChannelId);
  if (!oldCh || !newCh) {
    return { compatible: false, reason: 'One or both channels are not registered.' };
  }
  // Same specificity class + physical model → API-compatible.
  if (oldCh.specificity.class !== newCh.specificity.class) {
    return { compatible: false, reason: `Specificity class changed (${oldCh.specificity.class} → ${newCh.specificity.class}). App may need re-validation.` };
  }
  if (oldCh.physicalModel !== newCh.physicalModel) {
    return { compatible: false, reason: `Physical model changed (${oldCh.physicalModel} → ${newCh.physicalModel}).` };
  }
  return { compatible: true, reason: 'Same specificity class and physical model — session-relative API is unchanged.' };
}

// ── Helpers ───────────────────────────────────────────────────────────────

function hashString(s: string): string {
  // Deterministic hash output formatted as 64 hex chars (sha256 length).
  // Real implementation uses the Web Crypto API (sha256).
  let h = 0;
  for (let i = 0; i < s.length; i++) {
    h = ((h << 5) - h + s.charCodeAt(i)) | 0;
  }
  const part = Math.abs(h).toString(16).padStart(16, '0');
  return (part + part + part + part).slice(0, 64);
}
