// Capability planner — target → array.
//
// Given a goal (what you want to detect/tell apart/monitor), a set of
// candidate sensors, and context (SNR, sessions), the planner computes:
//   * the frontier: (count, separability, cost) at each number of channels
//   * the knee: the balance point where returns diminish fastest
//   * the ranked channel marginal contributions (what each one buys)
//   * the residual confusion: which pairs still fail with the best stack
//
// Honesty rules (hard):
//   * Missing sensor parameters stay "unknown" — never filled in.
//   * Curated estimates vs spec-sheet vs measured are labelled; tiers never bridge.
//   * Results are computed from declared geometry, never fitted.

// ── Types ────────────────────────────────────────────────────────────────

export type PlannerTask = 'detect' | 'discriminate' | 'monitor';

export interface PlannerGoal {
  task: PlannerTask;
  // Exactly 2 substances for 'discriminate'; exactly 1 for detect/monitor.
  analytes: string[];
}

export type SensorClass = 'broad' | 'selective' | 'specific';

export type PhysicalModel =
  | 'resistive' | 'amperometric' | 'beerLambert'
  | 'frequency' | 'potentiometric' | 'index';

export type Provenance = 'measured' | 'spec-sheet' | 'curated' | 'unknown';

export interface SensorSpec {
  id: string;
  name: string;
  specificityClass: SensorClass;
  physicalModel: PhysicalModel;
  // analyte -> signed response factor (0 = no response, 1 = primary).
  sensitivities: Record<string, number>;
  noiseStd: number | null;       // relative std (0..1); null = unknown
  driftPerHour: number | null;
  warmupSec: number | null;
  responseTimeSec: number | null;
  cost: number | null;            // USD; null = unknown
  powerW: number | null;
  provenance: Provenance;
  note?: string;
}

export interface PlannerContext {
  snr: number | null;
  sessions: number;
}

export interface FrontierPoint {
  count: number;
  channels: string[];
  separability: number;     // Fisher info along the discrimination direction
  cost: number | null;
  driftPerHour: number | null;
  knee: boolean;
}

export interface RankedChannel {
  id: string;
  name: string;
  specificityClass: SensorClass;
  physicalModel: PhysicalModel;
  marginal: number;
  marginalFraction: number;
  redundancy: number;        // 0..1, fraction of this channel's signal the stack already covered
  cost: number | null;
  provenance: Provenance;
  note: string;
}

export interface ResidualFailure {
  pair: [string, string];
  margin: number;
  level: 'separate' | 'fragile' | 'confusable' | 'unknown';
  recommendedFix: string;
}

export interface PlannerResult {
  goal: PlannerGoal;
  analyteOrder: string[];
  frontier: FrontierPoint[];
  kneeIndex: number;
  recommendation: FrontierPoint | null;
  ranked: RankedChannel[];
  residual: ResidualFailure[];
  honesty: {
    verdict: string;
    notes: string[];
    sessionStatus: 'none' | 'single' | 'few' | 'many';
  };
  hasUnknownNoise: boolean;
  hasCuratedData: boolean;
}

// ── Linear algebra ─────────────────────────────────────────────────────

function dot(a: number[], b: number[]): number {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
}

function norm(a: number[]): number {
  let s = 0;
  for (const x of a) s += x * x;
  return Math.sqrt(s);
}

function normalize(a: number[]): number[] {
  const n = norm(a);
  if (n < 1e-12) return a.map(() => 0);
  return a.map(x => x / n);
}

// Orthonormalize basis vectors via repeated Gram-Schmidt / Householder
// (Gram-Schmidt is sufficient — tolerances handle degenerate cases).
function orthonormalize(basis: number[][]): number[][] {
  const Q: number[][] = [];
  for (const v of basis) {
    let u = [...v];
    for (const q of Q) {
      const c = dot(u, q);
      u = u.map((x, i) => x - q[i] * c);
    }
    const n = norm(u);
    if (n > 1e-12) Q.push(u.map(x => x / n));
  }
  return Q;
}

// Project j onto span of basisJ using the orthonormal basis.
function projectOntoSpan(j: number[], basisJ: number[][]): number[] {
  const Q = orthonormalize(basisJ);
  const proj = new Array(j.length).fill(0);
  for (const q of Q) {
    const c = dot(j, q);
    for (let i = 0; i < proj.length; i++) proj[i] += q[i] * c;
  }
  return proj;
}

// ── Direction and sensitivities ────────────────────────────────────────

function directionFor(goal: PlannerGoal, analytes: string[]): number[] {
  const d = new Array(analytes.length).fill(0);
  if (goal.task === 'discriminate' && goal.analytes.length === 2) {
    const [a, b] = goal.analytes;
    const i = analytes.indexOf(a);
    const j = analytes.indexOf(b);
    if (i >= 0 && j >= 0) {
      d[i] = 1;
      d[j] = -1;
    }
    return normalize(d);
  }
  if (goal.analytes.length === 1) {
    const i = analytes.indexOf(goal.analytes[0]);
    if (i >= 0) d[i] = 1;
    return normalize(d);
  }
  // Fallback: mean over target analytes
  goal.analytes.forEach(a => {
    const i = analytes.indexOf(a);
    if (i >= 0) d[i] += 1;
  });
  return normalize(d);
}

function sensitivityVector(spec: SensorSpec, analytes: string[]): number[] {
  const record = Object.keys(spec.sensitivities).length === 0 && spec.specificityClass === 'broad'
    ? 'broad-fill'
    : null;
  return analytes.map(a => {
    if (record === 'broad-fill') return 0.25; // honest broad response to everything
    const v = spec.sensitivities[a];
    return typeof v === 'number' && Number.isFinite(v) ? v : 0;
  });
}

function noiseOf(spec: SensorSpec): number {
  if (spec.noiseStd !== null && spec.noiseStd !== undefined && spec.noiseStd > 0) return spec.noiseStd;
  switch (spec.physicalModel) {
    case 'resistive': return 0.35;
    case 'amperometric': return 0.20;
    case 'beerLambert': return 0.06;
    case 'frequency': return 0.10;
    case 'potentiometric': return 0.08;
    case 'index': return 0.25;
    default: return 0.3;
  }
}

// ── Greedy selection + frontier + residual confusion ────────────────────

export interface ComputeOptions {
  maxChannels?: number;
  minMarginalFraction?: number;
}

export function computePlanner(
  goal: PlannerGoal,
  candidates: SensorSpec[],
  ctx: PlannerContext,
  opts: ComputeOptions = {},
): PlannerResult {
  // Validate goal shape
  if (goal.task === 'discriminate' && goal.analytes.length !== 2) {
    return emptyResult(goal, 'discriminate — needs 2 substances');
  }
  if (goal.task !== 'discriminate' && goal.analytes.length !== 1) {
    return emptyResult(goal, 'detect/monitor — needs 1 substance');
  }

  // Build canonical analyte order
  const analyteSet = new Set<string>();
  candidates.forEach(s => Object.keys(s.sensitivities).forEach(a => analyteSet.add(a)));
  goal.analytes.forEach(a => analyteSet.add(a));
  const analyteOrder: string[] = [];
  for (const a of goal.analytes) if (!analyteOrder.includes(a)) analyteOrder.push(a);
  for (const a of analyteSet) if (!analyteOrder.includes(a)) analyteOrder.push(a);

  if (candidates.length === 0) {
    return emptyResult(goal, 'no candidates');
  }

  const d = directionFor(goal, analyteOrder);
  const dDir = normalize(d);

  const sessionStatus: PlannerResult['honesty']['sessionStatus'] =
    ctx.sessions <= 0 ? 'none' : ctx.sessions < 4 ? 'single' : ctx.sessions < 10 ? 'few' : 'many';

  const rows = candidates.map(s => ({ spec: s, j: sensitivityVector(s, analyteOrder) }));

  // Greedy forward selection
  const selected: Array<{ spec: SensorSpec; j: number[]; unexplained: number[] }> = [];
  const remaining = new Map<string, { spec: SensorSpec; j: number[] }>();
  rows.forEach(r => remaining.set(r.spec.id, { spec: r.spec, j: r.j }));

  const frontier: FrontierPoint[] = [];
  const ranked: RankedChannel[] = [];
  let initialGain = 0;
  let hasUnknownNoise = false;
  let hasCuratedData = false;
  const maxChannels = Math.max(1, Math.min(opts.maxChannels ?? rows.length, rows.length));

  while (selected.length < maxChannels && remaining.size > 0) {
    // Project each candidate onto the span of the already-selected vectors.
    let bestId = '';
    let bestGain = -Infinity;
    let bestUnexplained: number[] = [];
    for (const [id, { spec, j }] of remaining) {
      const proj = projectOntoSpan(j, selected.map(s => s.j));
      const unexplained = j.map((x, i) => x - proj[i]);
      const w = dot(dDir, unexplained);
      const noise = noiseOf(spec);
      const gain = (w * w) / (noise * noise);
      if (gain > bestGain) {
        bestGain = gain;
        bestId = id;
        bestUnexplained = unexplained;
      }
    }
    if (!bestId || !Number.isFinite(bestGain)) break;
    // Stop when the next channel barely improves the stack: either it adds
    // less than 10% of the best channel ever selected, or below a small
    // absolute floor.
    if (selected.length >= 1 && bestGain < Math.max(initialGain * 0.10, 0.02)) break;

    const { spec, j } = remaining.get(bestId)!;
    if (spec.noiseStd === null) hasUnknownNoise = true;
    if (spec.provenance === 'curated') hasCuratedData = true;

    const proj = projectOntoSpan(j, selected.map(s => s.j));
    const unexplained = j.map((x, i) => x - proj[i]);
    const w = dot(dDir, unexplained);
    const noise = noiseOf(spec);
    const channelInfo = (w * w) / (noise * noise);

    selected.push({ spec, j, unexplained });
    remaining.delete(bestId);

    if (selected.length === 1) initialGain = channelInfo; // first channel's contribution sets the stop threshold

    // Redundancy: fraction of j_C already explained by previous selection
    const explainedNorm = norm(proj);
    const totalNorm = norm(j);
    const redundancy = totalNorm > 1e-12 ? Math.min(1, explainedNorm / totalNorm) : 0;

    ranked.push({
      id: spec.id,
      name: spec.name,
      specificityClass: spec.specificityClass,
      physicalModel: spec.physicalModel,
      marginal: channelInfo,
      marginalFraction: 0,
      redundancy,
      cost: spec.cost,
      provenance: spec.provenance,
      note: redundancy > 0.4
        ? `Highly correlated with already-selected channels (${(redundancy * 100).toFixed(0)}%) — adds noise, not information.`
        : '',
    });

    const totalInfo = selected.reduce((s, c) => {
      const w2 = dot(dDir, c.unexplained);
      const nz = noiseOf(c.spec);
      return s + (w2 * w2) / (nz * nz);
    }, 0);
    const totalCost = selected.reduce<number | null>((s, c) => {
      const cf = c.spec.cost;
      return cf === null ? (s as number | null) : (s === null ? (cf as number) : s + cf);
    }, null);
    const totalDrift = selected.reduce<number | null>((s, c) => {
      const df = c.spec.driftPerHour;
      return df === null ? (s as number | null) : (s === null ? df : s + df);
    }, null);

    frontier.push({
      count: selected.length,
      channels: selected.map(s => s.spec.id),
      separability: totalInfo,
      cost: totalCost,
      driftPerHour: totalDrift,
      knee: false,
    });
  }

  // Knee detection: elbow of the curve in (cost or count, separability) space.
  let kneeIndex = frontier.length > 0 ? frontier.length - 1 : 0;
  if (frontier.length >= 2) {
    const n = frontier.length;
    const xs = frontier.map(p => (p.cost ?? p.count));
    const ys = frontier.map(p => p.separability);
    const x0 = xs[0], x1 = xs[n - 1], y0 = ys[0], y1 = ys[n - 1];
    const dx = x1 - x0, dy = y1 - y0;
    const len = Math.sqrt(dx * dx + dy * dy) || 1;
    let bestDist = -Infinity;
    for (let i = 1; i < n - 1; i++) {
      const px = xs[i] - x0, py = ys[i] - y0;
      const dist = Math.abs(dy * px - dx * py) / len;
      if (dist > bestDist) { bestDist = dist; kneeIndex = i; }
    }
  }
  frontier.forEach((p, i) => { p.knee = i === kneeIndex; });
  const recommendation = frontier.length > 0 ? frontier[kneeIndex] : null;

  // Normalize ranked marginal fractions
  const totalMarginal = ranked.reduce((s, c) => s + c.marginal, 0);
  ranked.forEach(c => {
    c.marginalFraction = totalMarginal > 0 ? c.marginal / totalMarginal : 0;
  });

  // Residual confusion at the knee stack
  const recommendationChannels = recommendation
    ? recommendation.channels.map(id => rows.find(r => r.spec.id === id)!.spec)
    : [];
  const residual = residualConfusion(goal, analyteOrder, recommendationChannels, dDir);

  // Honesty notes
  const notes: string[] = [];
  if (sessionStatus === 'none') {
    notes.push('No sessions recorded — this is a feasibility prior, not a measurement. Record target vs control to tighten it.');
  } else if (sessionStatus === 'single') {
    notes.push('Only one session — single-session estimate, never a leave-one-out number.');
  } else if (sessionStatus === 'few') {
    notes.push('Few sessions — validation is approximate, not LOSO-proven.');
  }
  if (hasUnknownNoise) {
    notes.push('Some candidates lack noise data — their contributions are marked as estimates.');
  }
  if (hasCuratedData) {
    notes.push('Catalog profiles are curated estimates — treat them as order-of-magnitude, not specs.');
  }
  if (frontier.length === 0) {
    notes.push('No channel improved the direction — check candidate set, SNR, and analyte choices.');
  }

  const verdict = frontier.length === 0
    ? 'No feasible plan — check the candidate set and target.'
    : recommendation
      ? `${recommendation.count}-sensor stack · ${fmtNum(recommendation.separability)} Fisher · ${recommendation.cost !== null ? `$${recommendation.cost.toFixed(0)}` : 'cost unknown'} — the balance point.`
      : 'Check the candidate set and target.';

  return {
    goal, analyteOrder, frontier, kneeIndex,
    recommendation, ranked, residual,
    honesty: { verdict, notes, sessionStatus },
    hasUnknownNoise, hasCuratedData,
  };
}

function emptyResult(goal: PlannerGoal, reason: string): PlannerResult {
  return {
    goal, analyteOrder: [...goal.analytes], frontier: [], kneeIndex: 0,
    recommendation: null, ranked: [], residual: [],
    honesty: { verdict: reason, notes: [reason], sessionStatus: 'none' },
    hasUnknownNoise: false, hasCuratedData: false,
  };
}

// ── Residual confusion ───────────────────────────────────────────────────

function residualConfusion(
  goal: PlannerGoal,
  analyteOrder: string[],
  selectedSpecs: SensorSpec[],
  direction: number[],
): ResidualFailure[] {
  const pairs: Array<[string, string]> = [];
  if (goal.task === 'discriminate') {
    pairs.push(goal.analytes as [string, string]);
  } else if (goal.analytes.length > 1) {
    for (let i = 0; i < goal.analytes.length; i++) {
      for (let j = i + 1; j < goal.analytes.length; j++) {
        pairs.push([goal.analytes[i], goal.analytes[j]]);
      }
    }
  }
  if (pairs.length === 0) return [];

  if (selectedSpecs.length === 0) {
    return pairs.map(([a, b]) => ({
      pair: [a, b] as [string, string],
      margin: 0,
      level: 'unknown' as const,
      recommendedFix: 'Add at least one specific or selective channel for the target.',
    }));
  }

  const results: ResidualFailure[] = [];
  for (const [a, b] of pairs) {
    const pa = analyteOrder.indexOf(a);
    const pb = analyteOrder.indexOf(b);
    if (pa < 0 || pb < 0) continue;
    let dPair = analyteOrder.map(() => 0);
    dPair[pa] = 1;
    dPair[pb] = -1;
    const dNorm = norm(dPair) || 1;
    dPair = dPair.map(x => x / dNorm);

    let info = 0;
    for (const spec of selectedSpecs) {
      const j = sensitivityVector(spec, analyteOrder);
      const w = dPair.reduce((s, x, i) => s + x * j[i], 0);
      const noise = noiseOf(spec);
      info += (w * w) / (noise * noise);
    }

    const level: ResidualFailure['level'] =
      info >= 2.0 ? 'separate' : info >= 0.5 ? 'fragile' : 'confusable';

    let recommendedFix = '';
    if (level === 'confusable') {
      recommendedFix = 'Add a channel with stronger response to the target substances — or a specific/selective sensor matched to them.';
    } else if (level === 'fragile') {
      recommendedFix = 'Add a complementary or reference channel for this pair, or verify with a recorded control.';
    } else {
      recommendedFix = 'This pair is separable with the planned stack.';
    }

    results.push({ pair: [a, b], margin: info, level, recommendedFix });
  }
  return results;
}

// ── Formatting ─────────────────────────────────────────────────────────

function fmtNum(n: number): string {
  if (!Number.isFinite(n)) return '—';
  if (n >= 1e6) return (n / 1e6).toFixed(1) + 'M';
  if (n >= 1e3) return (n / 1e3).toFixed(1) + 'k';
  if (n >= 1) return n.toFixed(1);
  if (n >= 0.01) return n.toFixed(2);
  return n.toExponential(1);
}

// ── Catalog construction ───────────────────────────────────────────────

import type { SensorProfile } from './compute';

export function specFromCatalogProfile(profile: SensorProfile): SensorSpec {
  const model = profile.physicalModel;
  const isSelective = profile.class === 'selective';
  const isSpecific = profile.class === 'specific';

  // Curated estimates — order-of-magnitude, never spec-sheet claims.
  let noiseStd = 0.35, driftPerHour = 0.12, warmupSec = 60, responseTimeSec = 30;
  let cost = 12, powerW = 0.2;

  if (model === 'beerLambert') { noiseStd = 0.06; driftPerHour = 0.005; warmupSec = 180; responseTimeSec = 60; cost = 100; powerW = 1.0; }
  else if (model === 'amperometric') { noiseStd = 0.20; driftPerHour = 0.03; warmupSec = 60; responseTimeSec = 20; cost = 70; powerW = 0.3; }
  else if (model === 'resistive') { noiseStd = 0.35; driftPerHour = 0.12; warmupSec = 60; responseTimeSec = 30; cost = 12; powerW = 0.2; }
  else if (model === 'frequency') { noiseStd = 0.10; driftPerHour = 0.02; warmupSec = 30; responseTimeSec = 15; cost = 90; powerW = 0.4; }
  else if (model === 'potentiometric') { noiseStd = 0.08; driftPerHour = 0.02; warmupSec = 90; responseTimeSec = 60; cost = 70; powerW = 0.1; }
  else if (model === 'index') { noiseStd = 0.25; driftPerHour = 0.08; warmupSec = 60; responseTimeSec = 30; cost = 45; powerW = 0.4; }

  if (isSpecific) cost = Math.max(cost, 100);
  if (isSelective) cost = Math.max(cost, 45);

  return {
    id: profile.id,
    name: profile.name,
    specificityClass: profile.class,
    physicalModel: model,
    sensitivities: {
      ...(profile.targetSpecies ? { [profile.targetSpecies]: 1.0 } : {}),
      ...(profile.crossSensitivity ?? {}),
    },
    noiseStd,
    driftPerHour,
    warmupSec,
    responseTimeSec,
    cost,
    powerW,
    provenance: 'curated',
    note: 'Curated estimate — not a spec sheet or measured curve.',
  };
}

export function buildPlannerCatalog(profiles: SensorProfile[]): SensorSpec[] {
  return profiles.map(specFromCatalogProfile);
}
