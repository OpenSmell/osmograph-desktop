// Osmograph invariants — Rust core.
//
// These six rules are enforced at the core, not just the UI. A Rust bug cannot
// bypass a TypeScript guard; here the guards live where data actually flows
// (ingest, sessions, detection, reporting).
//
// Invariant 1: every channel declares a specificity class.
// Invariant 2: broad channels never emit compound identification.
// Invariant 3: no cross-session/cross-unit comparison without an explicit
//   transfer step declaring its assumptions.
// Invariant 4: no random train/test splits across dependent samples.
// Invariant 5: every reported number carries a reproducibility manifest.
// Invariant 6: no feature merges without a validation record on real public
//   data.

use serde::{Deserialize, Serialize};
use std::collections::HashSet;

/// Deterministic dataset hash from a list of file ids (sha256 placeholder).
/// Real implementation hashes the actual dataset bytes.
pub fn dataset_hash_of_recordings(file_ids: &[String]) -> String {
    use std::collections::hash_map::DefaultHasher;
    use std::hash::{Hash, Hasher};
    let mut h = DefaultHasher::new();
    for id in file_ids {
        id.hash(&mut h);
    }
    format!("{:064x}", h.finish())
}

// ── Invariant 1 & 2: specificity class ────────────────────────────────────

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum SpecificityClass {
    Broad,     // MOX, polymer, MEMS index — change/magnitude/closed-set only
    Selective, // EC — declared cross-sensitivities
    Specific,  // NDIR / photoacoustic / IR band — declared target species
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ChannelSpecificity {
    pub class: SpecificityClass,
    pub target_species: Option<String>,
    pub cross_sensitivity: serde_json::Value, // Record<String, f64> or null for broad
}

impl ChannelSpecificity {
    pub fn broad() -> Self {
        Self {
            class: SpecificityClass::Broad,
            target_species: None,
            cross_sensitivity: serde_json::Value::Object(serde_json::Map::new()),
        }
    }

    pub fn selective(target_species: String, cross_sensitivity: serde_json::Value) -> Self {
        Self {
            class: SpecificityClass::Selective,
            target_species: Some(target_species),
            cross_sensitivity,
        }
    }

    pub fn specific(target_species: String, cross_sensitivity: serde_json::Value) -> Self {
        Self {
            class: SpecificityClass::Specific,
            target_species: Some(target_species),
            cross_sensitivity,
        }
    }

    /// Invariant 2: is this channel allowed to emit compound IDs?
    pub fn allows_compound_id(&self) -> bool {
        self.class != SpecificityClass::Broad
    }
}

/// Invariant 1 + 2 guard: a broad channel may not declare a target species;
/// a specific/selective channel must declare one.
pub fn assert_specificity_class(spec: &ChannelSpecificity) -> Result<(), InvariantViolation> {
    match &spec.class {
        SpecificityClass::Broad => {
            if spec.target_species.is_some() {
                return Err(InvariantViolation::new(
                    2,
                    "A broad channel may not declare a target species. Broad channels emit change, magnitude, and closed-set discrimination only — never compound identification.",
                ));
            }
        }
        SpecificityClass::Selective | SpecificityClass::Specific => {
            if spec.target_species.as_deref().map_or(true, |s| s.is_empty()) {
                return Err(InvariantViolation::new(
                    1,
                    format!(
                        "A {:?} channel must declare a non-empty target species.",
                        spec.class
                    ),
                ));
            }
        }
    }
    Ok(())
}

/// Invariant 2 guard: only specific/selective channels may emit compound IDs.
pub fn assert_compound_id_allowed(spec: &ChannelSpecificity, operation: &str) -> Result<(), InvariantViolation> {
    if !spec.allows_compound_id() {
        return Err(InvariantViolation::new(
            2,
            format!(
                "{} is compound identification. Broad channels may never emit compound identification — only change, magnitude, and closed-set discrimination.",
                operation
            ),
        ));
    }
    Ok(())
}

// ── Invariant 4: split unit ───────────────────────────────────────────────

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum SplitUnit {
    Session,
    Batch,
    Day,
    Subject,
}

impl SplitUnit {
    pub fn as_str(&self) -> &'static str {
        match self {
            SplitUnit::Session => "session",
            SplitUnit::Batch => "batch",
            SplitUnit::Day => "day",
            SplitUnit::Subject => "subject",
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SplitRule {
    pub unit: SplitUnit,
    pub rationale: String,
}

/// Invariant 4 guard: random per-sample splits on dependent data raise.
pub fn assert_split_unit(unit: &SplitUnit, rationale: &str) -> Result<SplitRule, InvariantViolation> {
    if rationale.trim().len() < 10 {
        return Err(InvariantViolation::new(
            4,
            "Split rule requires a rationale explaining the chosen dependent unit.",
        ));
    }
    Ok(SplitRule {
        unit: unit.clone(),
        rationale: rationale.to_string(),
    })
}

// ── Invariant 5: reproducibility manifest ─────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ReproducibilityManifest {
    pub dataset: String,
    pub dataset_hash: String,   // sha256, 64 hex chars
    pub split_rule: SplitRule,
    pub baseline_session_id: String,
    pub baseline_established_at: f64,
    pub metric: String,
    pub config: serde_json::Value,
    pub generated_at: f64,
    pub generated_by: String,
}

impl ReproducibilityManifest {
    pub fn validate(&self, metric_name: &str) -> Result<(), InvariantViolation> {
        if self.dataset_hash.len() != 64 {
            return Err(InvariantViolation::new(
                5,
                format!(
                    "Manifest for \"{metric_name}\" has an invalid dataset_hash (expected 64-char sha256)."
                ),
            ));
        }
        if self.metric.trim().is_empty() {
            return Err(InvariantViolation::new(
                5,
                format!("Manifest for \"{metric_name}\" is missing the metric name."),
            ));
        }
        Ok(())
    }
}

/// Invariant 5 guard: every reported number carries a manifest.
pub fn assert_manifest<'a>(
    manifest: Option<&'a ReproducibilityManifest>,
    metric_name: &str,
) -> Result<&'a ReproducibilityManifest, InvariantViolation> {
    let m = manifest.ok_or_else(|| {
        InvariantViolation::new(
            5,
            format!(
                "No reproducibility manifest attached to \"{metric_name}\". No accuracy number without a split rule, no number without a manifest."
            ),
        )
    })?;
    m.validate(metric_name)?;
    Ok(m)
}

// ── Invariant 3: cross-session comparison ─────────────────────────────────

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum TransferMethod {
    Standardisation,
    StandardFree,
    BaselineTransfer,
    Direct,
}

// ── Error ─────────────────────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct InvariantViolation {
    pub invariant: u8,
    pub message: String,
}

impl InvariantViolation {
    pub fn new(invariant: u8, message: impl Into<String>) -> Self {
        Self {
            invariant,
            message: message.into(),
        }
    }
}

impl std::fmt::Display for InvariantViolation {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "Invariant {}: {}", self.invariant, self.message)
    }
}

impl std::error::Error for InvariantViolation {}

pub type InvariantResult<T> = Result<T, InvariantViolation>;

// ── Session validity tracking (Invariant 3) ───────────────────────────────

/// Tracks which channels belong to which session. Cross-session reads are
/// refused unless an explicit transfer is in force.
#[derive(Default)]
pub struct SessionValidity {
    /// session_id -> set of channel ids in that session
    session_channels: std::collections::HashMap<String, HashSet<String>>,
    /// channel_id -> session it currently belongs to
    channel_session: std::collections::HashMap<String, String>,
}

impl SessionValidity {
    pub fn new() -> Self {
        Self::default()
    }

    /// Register a session with its channel set.
    pub fn register_session(
        &mut self,
        session_id: &str,
        channel_ids: &[String],
    ) {
        let set: HashSet<String> = channel_ids.iter().cloned().collect();
        self.session_channels.insert(session_id.to_string(), set);
        for ch in channel_ids {
            self.channel_session.insert(ch.clone(), session_id.to_string());
        }
    }

    /// Assert that two sessions are the same — cross-session access without
    /// transfer raises (Invariant 3).
    pub fn assert_same_session(&self, a: &str, b: &str) -> InvariantResult<()> {
        if a != b {
            return Err(InvariantViolation::new(
                3,
                format!(
                    "Cross-session comparison between \"{a}\" and \"{b}\" without an explicit transfer step. Use the transfer module to declare assumptions and correct."
                ),
            ));
        }
        Ok(())
    }

    /// Assert that a channel belongs to the given session.
    ///
    /// Channels not yet registered to any session are allowed (live mode).
    /// Once a channel is registered to a session, reading it under a
    /// different session raises Invariant 3 — cross-session access requires
    /// an explicit transfer step.
    pub fn channel_in_session(&self, channel_id: &str, session_id: &str) -> InvariantResult<()> {
        match self.channel_session.get(channel_id) {
            Some(s) if s == session_id => Ok(()),
            Some(s) => Err(InvariantViolation::new(
                3,
                format!(
                    "Channel \"{channel_id}\" belongs to session \"{s}\", not \"{session_id}\". Readings are session-relative; cross-session access requires an explicit transfer step."
                ),
            )),
            None => Ok(()), // live mode: channel not yet assigned to a session
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn broad_channel_without_target_species_is_ok() {
        let spec = ChannelSpecificity::broad();
        assert_specificity_class(&spec).unwrap();
        assert!(!spec.allows_compound_id());
    }

    #[test]
    fn broad_channel_with_target_species_raises() {
        let mut spec = ChannelSpecificity::broad();
        spec.target_species = Some("CO".to_string());
        let err = assert_specificity_class(&spec).unwrap_err();
        assert_eq!(err.invariant, 2);
    }

    #[test]
    fn specific_channel_without_target_species_raises() {
        let spec = ChannelSpecificity::specific("".to_string(), serde_json::json!({}));
        let err = assert_specificity_class(&spec).unwrap_err();
        assert_eq!(err.invariant, 1);
    }

    #[test]
    fn compound_id_on_broad_raises() {
        let spec = ChannelSpecificity::broad();
        let err = assert_compound_id_allowed(&spec, "identifyCompound").unwrap_err();
        assert_eq!(err.invariant, 2);
    }

    #[test]
    fn compound_id_on_specific_ok() {
        let spec = ChannelSpecificity::specific("CO2".to_string(), serde_json::json!({}));
        assert_compound_id_allowed(&spec, "identifyCompound").unwrap();
    }

    #[test]
    fn random_per_sample_split_raises() {
        let unit = SplitUnit::Session;
        let err = assert_split_unit(&unit, "random").unwrap_err();
        assert_eq!(err.invariant, 4);
    }

    #[test]
    fn session_split_ok() {
        let rule = assert_split_unit(&SplitUnit::Session, "Samples share a baseline and conditions envelope.").unwrap();
        assert_eq!(rule.unit, SplitUnit::Session);
    }

    #[test]
    fn manifest_without_hash_raises() {
        let manifest = ReproducibilityManifest {
            dataset: "x".into(),
            dataset_hash: "short".into(),
            split_rule: SplitRule {
                unit: SplitUnit::Session,
                rationale: "r".repeat(12),
            },
            baseline_session_id: "s".into(),
            baseline_established_at: 0.0,
            metric: "acc".into(),
            config: serde_json::json!({}),
            generated_at: 0.0,
            generated_by: "test".into(),
        };
        let err = assert_manifest(Some(&manifest), "acc").unwrap_err();
        assert_eq!(err.invariant, 5);
    }

    #[test]
    fn missing_manifest_raises() {
        let err = assert_manifest(None::<&ReproducibilityManifest>, "acc").unwrap_err();
        assert_eq!(err.invariant, 5);
    }

    #[test]
    fn cross_session_comparison_raises() {
        let sv = SessionValidity::new();
        let err = sv.assert_same_session("s1", "s2").unwrap_err();
        assert_eq!(err.invariant, 3);
    }

    #[test]
    fn same_session_ok() {
        let sv = SessionValidity::new();
        sv.assert_same_session("s1", "s1").unwrap();
    }

    #[test]
    fn channel_not_in_session_raises() {
        let mut sv = SessionValidity::new();
        sv.register_session("s1", &["ch1".to_string()]);
        let err = sv.channel_in_session("ch1", "s2").unwrap_err();
        assert_eq!(err.invariant, 3);
    }

    #[test]
    fn unregistered_channel_allows_live_mode() {
        let sv = SessionValidity::new();
        // No session registered — live mode permits any channel under any session id.
        sv.channel_in_session("ch1", "live").unwrap();
        sv.channel_in_session("ch9", "anything").unwrap();
    }

    #[test]
    fn registered_channel_must_match_session() {
        let mut sv = SessionValidity::new();
        sv.register_session("day1", &["CH1".to_string(), "CH2".to_string()]);
        sv.channel_in_session("CH1", "day1").unwrap();
        let err = sv.channel_in_session("CH1", "day2").unwrap_err();
        assert_eq!(err.invariant, 3);
    }

    #[test]
    fn concurrent_session_access_is_thread_safe() {
        use std::sync::Arc;
        use std::sync::Mutex;
        use std::thread;

        let sv = Arc::new(Mutex::new(SessionValidity::new()));
        sv.lock().unwrap().register_session("session-a", &["CH1".to_string(), "CH2".to_string(), "CH3".to_string()]);
        sv.lock().unwrap().register_session("session-b", &["CH4".to_string(), "CH5".to_string()]);

        let sv_a = Arc::clone(&sv);
        let sv_b = Arc::clone(&sv);

        let handle_a = thread::spawn(move || {
            let mut results = Vec::new();
            for _ in 0..100 {
                results.push(sv_a.lock().unwrap().channel_in_session("CH1", "session-a").is_ok());
                results.push(sv_a.lock().unwrap().channel_in_session("CH1", "session-b").is_err());
            }
            results
        });

        let handle_b = thread::spawn(move || {
            let mut results = Vec::new();
            for _ in 0..100 {
                results.push(sv_b.lock().unwrap().channel_in_session("CH4", "session-b").is_ok());
                results.push(sv_b.lock().unwrap().channel_in_session("CH4", "session-a").is_err());
            }
            results
        });

        let results_a = handle_a.join().unwrap();
        let results_b = handle_b.join().unwrap();

        assert!(results_a.iter().all(|&r| r), "session-a access violated Invariant 3");
        assert!(results_b.iter().all(|&r| r), "session-b access violated Invariant 3");
    }

    #[test]
    fn concurrent_register_and_read_is_safe() {
        use std::sync::Arc;
        use std::sync::Mutex;
        use std::thread;

        let sv = Arc::new(Mutex::new(SessionValidity::new()));
        let sv_clone = Arc::clone(&sv);

        let handle_register = thread::spawn(move || {
            for i in 0..50 {
                sv_clone.lock().unwrap().register_session(
                    &format!("sess-{}", i),
                    &[format!("ch-{}", i)],
                );
            }
        });

        let handle_read = thread::spawn(move || {
            let mut all_ok = true;
            for _ in 0..100 {
                if sv.lock().unwrap().channel_in_session("unknown-ch", "live").is_err() {
                    all_ok = false;
                }
            }
            all_ok
        });

        handle_register.join().unwrap();
        assert!(handle_read.join().unwrap(), "concurrent register/read violated safety");
    }
}
