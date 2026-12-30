//! Actuation scopes for Vials — remember-and-revoke grants with graduated
//! confirmation classes.
//!
//! A Vial is a separate installable app with its own manifest, HTML, and
//! assets — not core Osmograph. The VialHostSnapshot boundary (vialHost.ts)
//! is the only surface the Vial can read. Actuation is the mirror: the Vial
//! can *request* an action, but the host decides whether to grant it, and the
//! user must confirm.
//!
//! Graduated confirmation classes:
//!   - "inform"   — notify only, no user action required (e.g. log a metric)
//!   - "confirm"  — one-click acknowledge (e.g. change detection config)
//!   - "authorize" — explicit allow/deny with hash re-prompt on change
//!                (e.g. actuate hardware, change calibration)
//!
//! Grants are remembered per (vialId, scope) and revoked on demand.
//! Changing a Vial's manifest hash invalidates all grants for that Vial
//! and forces re-approval on next use.

export const ACTUATION_SCHEMA = 'osmograph.vial-actuation/1' as const;

/** Graduated confirmation classes. Higher classes require more explicit
 *  user action and are invalidated more aggressively. */
export type ConfirmationClass = 'inform' | 'confirm' | 'authorize';

/** Actuation scope: what a Vial is asking to do. */
export interface ActuationScope {
  /** Stable scope id, e.g. "set-detection-config", "actuate-fan", "set-baseline". */
  id: string;
  /** Human-readable description shown to the user at grant time. */
  label: string;
  /** Confirmation class required. */
  confirmClass: ConfirmationClass;
  /** Whether this scope can persist across app restarts. */
  persistent: boolean;
  /** Scope-specific parameters the Vial supplies at request time. */
  params?: Record<string, unknown>;
}

/** A granted actuation scope. */
export interface ActuationGrant {
  vialId: string;
  scopeId: string;
  confirmClass: ConfirmationClass;
  /** Manifest hash of the Vial at grant time. Any change invalidates. */
  manifestHash: string;
  /** When the grant was issued. */
  grantedAt: number;
  /** When the grant expires (null = persistent until revoked). */
  expiresAt: number | null;
  /** Parameters captured at grant time. */
  params: Record<string, unknown>;
}

/** A pending actuation request from a Vial awaiting user confirmation. */
export interface ActuationRequest {
  id: string;
  vialId: string;
  scopeId: string;
  confirmClass: ConfirmationClass;
  manifestHash: string;
  params: Record<string, unknown>;
  createdAt: number;
  expiresAt: number;
}

/** Grant store: persisted in localStorage keyed by "osmograph.actuation.grants". */
export class ActuationGrantStore {
  private grants: Map<string, ActuationGrant> = new Map();

  constructor(private storage: Storage) {
    this.load();
  }

  private load(): void {
    try {
      const raw = this.storage.getItem('osmograph.actuation.grants');
      if (raw) {
        const parsed = JSON.parse(raw) as Array<ActuationGrant>;
        for (const g of parsed) {
          this.grants.set(`${g.vialId}:${g.scopeId}`, g);
        }
      }
    } catch {
      // Ignore corrupt storage; start fresh.
    }
  }

  private save(): void {
    try {
      this.storage.setItem(
        'osmograph.actuation.grants',
        JSON.stringify(Array.from(this.grants.values())),
      );
    } catch {
      // Ignore quota errors; grants are advisory.
    }
  }

  /** Grant a scope to a Vial, replacing any existing grant for the same
   *  (vialId, scopeId). */
  grant(g: ActuationGrant): void {
    this.grants.set(`${g.vialId}:${g.scopeId}`, g);
    this.save();
  }

  /** Revoke all grants for a Vial. */
  revokeVial(vialId: string): void {
    for (const [k, g] of this.grants) {
      if (g.vialId === vialId) this.grants.delete(k);
    }
    this.save();
  }

  /** Revoke a specific scope grant. */
  revokeScope(vialId: string, scopeId: string): void {
    this.grants.delete(`${vialId}:${scopeId}`);
    this.save();
  }

  /** Look up a grant for a (vialId, scopeId). Returns null if missing or
   *  expired. */
  get(vialId: string, scopeId: string): ActuationGrant | null {
    const g = this.grants.get(`${vialId}:${scopeId}`);
    if (!g) return null;
    if (g.expiresAt !== null && Date.now() > g.expiresAt) {
      this.grants.delete(`${vialId}:${scopeId}`);
      this.save();
      return null;
    }
    return g;
  }

  /** Invalidate all grants for a Vial whose manifest hash changed. Call this
   *  whenever a Vial's manifest is (re)loaded. Returns the set of vialIds
   *  that had grants invalidated. */
  invalidateOnHashChange(vialId: string, newHash: string): string[] {
    const invalidated: string[] = [];
    for (const [k, g] of this.grants) {
      if (g.vialId === vialId && g.manifestHash !== newHash) {
        this.grants.delete(k);
        invalidated.push(vialId);
      }
    }
    if (invalidated.length > 0) this.save();
    return invalidated;
  }

  /** All active grants, for UI display. */
  list(): ActuationGrant[] {
    const now = Date.now();
    const valid: ActuationGrant[] = [];
    for (const g of this.grants.values()) {
      if (g.expiresAt !== null && now > g.expiresAt) continue;
      valid.push(g);
    }
    return valid;
  }
}

/** Minimum confirmation class required for each scope id. The platform
 *  defines the default table; Vials can request additional scopes but
   *  the host decides the class. */
export const DEFAULT_SCOPE_CLASSES: Record<string, ConfirmationClass> = {
  'read-snapshot': 'inform',
  'set-detection-config': 'confirm',
  'set-baseline': 'confirm',
  'set-transforms': 'confirm',
  'actuate-fan': 'authorize',
  'actuate-buzzer': 'authorize',
  'actuate-led': 'authorize',
  'set-calibration': 'authorize',
  'export-data': 'confirm',
};

/** Check whether a Vial is granted a scope at the given confirmation class. */
export function isGranted(
  store: ActuationGrantStore,
  vialId: string,
  scopeId: string,
  requiredClass: ConfirmationClass,
): boolean {
  const g = store.get(vialId, scopeId);
  if (!g) return false;
  const classRank = { inform: 0, confirm: 1, authorize: 2 };
  return classRank[g.confirmClass] >= classRank[requiredClass];
}

/** Confirmation class rank for UI comparison. */
export function confirmClassRank(c: ConfirmationClass): number {
  return { inform: 0, confirm: 1, authorize: 2 }[c];
}
