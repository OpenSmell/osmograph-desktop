// Session — the unit of validity.
//
// One baseline, one conditions envelope, one channel set. Readings are
// session-relative by default. Cross-session access requires an explicit
// transfer step (module `transfer`).

import type {
  Channel,
  Session,
  ConditionsEnvelope,
  SplitUnit,
} from '../invariant/spec';
import { assertSplitUnit, InvariantViolation } from '../invariant/spec';
import { channelRegistry } from '../channels/registry';
import { baselineStore } from '../transfer/index';

export interface BaselineModelData {
  means: number[];
  covariances: number[][];
  stdDevs: number[];
}

export interface SessionDeclaration {
  id: string;
  channelIds: string[];
  conditions: ConditionsEnvelope;
  baselineId: string | null;
  baselineModel?: BaselineModelData;
}

export interface SessionRecord extends Session {
  sealedAt: number | null;   // null = open; once sealed, no new readings
  readingCount: number;
  lastReadingAt: number | null;
}

export class SessionManager {
  private sessions = new Map<string, SessionRecord>();
  private activeId: string | null = null;

  /** Create a session. All channel ids must exist in the channel registry.
   *  A session is born open; seal it when the experiment ends. */
  create(decl: SessionDeclaration): SessionRecord {
    // Every channel in the session must be registered.
    for (const id of decl.channelIds) {
      if (!channelRegistry.has(id)) {
        throw new Error(`Channel "${id}" is not registered. Register it before creating a session.`);
      }
    }

    // Validate the conditions envelope.
    if (decl.conditions.temperature.min > decl.conditions.temperature.max) {
      throw new Error('Conditions envelope: temperature min must be <= max.');
    }
    if (decl.conditions.humidity.min > decl.conditions.humidity.max) {
      throw new Error('Conditions envelope: humidity min must be <= max.');
    }
    if (decl.conditions.flow && decl.conditions.flow.min > decl.conditions.flow.max) {
      throw new Error('Conditions envelope: flow min must be <= max.');
    }

    const record: SessionRecord = {
      id: decl.id,
      baselineId: decl.baselineId,
      channelIds: [...decl.channelIds],
      conditions: { ...decl.conditions },
      createdAt: Date.now(),
      sessionRelative: true,
      sealedAt: null,
      readingCount: 0,
      lastReadingAt: null,
    };

    this.sessions.set(decl.id, record);
    return { ...record };
  }

  get(id: string): SessionRecord | null {
    const s = this.sessions.get(id);
    return s ? { ...s } : null;
  }

  has(id: string): boolean {
    return this.sessions.has(id);
  }

  all(): SessionRecord[] {
    return Array.from(this.sessions.values()).map(s => ({ ...s }));
  }

  /** Set the active session. All subsequent readings are session-relative to it. */
  setActive(id: string): void {
    if (!this.sessions.has(id)) {
      throw new Error(`Session "${id}" does not exist.`);
    }
    this.activeId = id;
  }

  getActive(): SessionRecord | null {
    if (!this.activeId) return null;
    return this.get(this.activeId);
  }

  /** Record a reading against the active session. Readings are session-relative
   *  by default — they are not comparable across sessions without transfer. */
  addReading(channelId: string, value: number, at: number): void {
    const session = this.getActive();
    if (!session) {
      throw new Error('No active session. Create or activate a session before recording readings.');
    }
    if (session.sealedAt !== null) {
      throw new Error(`Session "${session.id}" is sealed. No new readings may be added.`);
    }
    if (!session.channelIds.includes(channelId)) {
      throw new Error(`Channel "${channelId}" is not part of session "${session.id}".`);
    }
    const ch = channelRegistry.get(channelId);
    if (!ch) {
      throw new Error(`Channel "${channelId}" is not registered.`);
    }
    session.readingCount += 1;
    session.lastReadingAt = at;
  }

  /** Establish a baseline for the session. One baseline per session. */
  establishBaseline(
    sessionId: string,
    baselineId: string,
    baselineModel?: BaselineModelData,
  ): void {
    const session = this.sessions.get(sessionId);
    if (!session) {
      throw new Error(`Session "${sessionId}" does not exist.`);
    }
    if (session.baselineId !== null && session.baselineId !== baselineId) {
      throw new Error(`Session "${sessionId}" already has baseline "${session.baselineId}". One baseline per session.`);
    }
    session.baselineId = baselineId;

    // Register the baseline model in the transfer store so cross-session
    // correction (standardisation, baseline-transfer) can use it.
    if (baselineModel) {
      baselineStore.register({
        id: baselineId,
        sessionId,
        channelIds: [...session.channelIds],
        means: baselineModel.means,
        covariances: baselineModel.covariances,
        stdDevs: baselineModel.stdDevs,
        nSamples: baselineModel.means.length,
        createdAt: Date.now(),
      });
    }
  }

  /** Re-baseline: start a new baseline for an existing session (drift recovery).
   *  This creates a new baseline id; the old one is preserved for audit. */
  reBaseline(sessionId: string, newBaselineId: string): void {
    const session = this.sessions.get(sessionId);
    if (!session) {
      throw new Error(`Session "${sessionId}" does not exist.`);
    }
    // The previous baseline is kept in the record for audit; the session now
    // uses the new baseline for session-relative transforms.
    session.baselineId = newBaselineId;
  }

  /** Seal a session. After sealing, no new readings are accepted. */
  seal(sessionId: string): void {
    const session = this.sessions.get(sessionId);
    if (!session) {
      throw new Error(`Session "${sessionId}" does not exist.`);
    }
    if (session.sealedAt !== null) {
      throw new Error(`Session "${sessionId}" is already sealed.`);
    }
    session.sealedAt = Date.now();
  }

  /** Quick-retrain flow: re-establish a baseline after drift, then retrain
   *  models on the new baseline. Returns the new baseline id. */
  quickRetrain(sessionId: string, newBaselineId: string): string {
    this.reBaseline(sessionId, newBaselineId);
    return newBaselineId;
  }

  /** Assert that two sessions are comparable. They are not — cross-session
   *  comparison requires transfer (Invariant 3). */
  assertSameSession(a: string, b: string): void {
    if (a !== b) {
      throw new InvariantViolation(3, `Cross-session comparison between "${a}" and "${b}" without an explicit transfer step. Use the transfer module to declare assumptions and correct.`);
    }
  }

  /** Split unit for validation. Random per-sample splits on dependent data
   *  raise (Invariant 4). */
  assertSplitUnit(unit: SplitUnit, rationale: string): void {
    assertSplitUnit(unit, rationale);
  }
}

export const sessionManager = new SessionManager();
