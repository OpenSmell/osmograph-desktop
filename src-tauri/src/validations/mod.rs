// Validation manifests for Invariant 6: no feature merges without a
// validation record on real public data.
//
// Each validation record is a JSON file under <recordings_dir>/validations/
// documenting that a new channel/sensor/feature was validated against real
// public data before being merged into the rig configuration.

use serde::{Deserialize, Serialize};
use std::fs;
use std::path::PathBuf;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ValidationRecord {
    pub feature_id: String,
    pub feature_type: String, // "channel" | "sensor" | "model" | "pipeline"
    pub dataset_used: String,
    pub dataset_hash: String, // sha256 of the public dataset bytes
    pub validation_date: f64,
    pub result: ValidationResult,
    pub validator: String, // who ran the validation
    pub notes: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub enum ValidationResult {
    Passed,
    Failed,
    Pending,
}

impl ValidationRecord {
    pub fn path(dir: &std::path::Path, feature_id: &str) -> PathBuf {
        dir.join(format!("{}.json", feature_id))
    }

    pub fn load(dir: &std::path::Path, feature_id: &str) -> Option<Self> {
        let p = Self::path(dir, feature_id);
        fs::read_to_string(&p).ok().and_then(|s| serde_json::from_str(&s).ok())
    }

    pub fn save(&self, dir: &std::path::Path) -> Result<(), String> {
        fs::create_dir_all(dir).map_err(|e| e.to_string())?;
        let p = Self::path(dir, &self.feature_id);
        let json = serde_json::to_string_pretty(self).map_err(|e| e.to_string())?;
        fs::write(&p, json).map_err(|e| e.to_string())
    }

    pub fn list_all(dir: &std::path::Path) -> Result<Vec<Self>, String> {
        if !dir.exists() {
            return Ok(vec![]);
        }
        let mut records = vec![];
        for entry in fs::read_dir(dir).map_err(|e| e.to_string())? {
            let entry = entry.map_err(|e| e.to_string())?;
            let path = entry.path();
            if path.extension().map_or(false, |e| e == "json") {
                if let Ok(s) = fs::read_to_string(&path) {
                    if let Ok(record) = serde_json::from_str::<Self>(&s) {
                        records.push(record);
                    }
                }
            }
        }
        records.sort_by(|a, b| a.feature_id.cmp(&b.feature_id));
        Ok(records)
    }
}

/// Checks whether a feature has a passing validation record on real public data.
/// Returns Ok if validated, Err if not (Invariant 6 violation).
pub fn assert_feature_validated(
    dir: &std::path::Path,
    feature_id: &str,
) -> Result<ValidationRecord, String> {
    let record = ValidationRecord::load(dir, feature_id)
        .ok_or_else(|| format!("Invariant 6: feature \"{feature_id}\" has no validation record on real public data. No feature merges without validation."))?;
    match record.result {
        ValidationResult::Passed => Ok(record),
        ValidationResult::Failed => Err(format!(
            "Invariant 6: feature \"{feature_id}\" validation failed ({:?}). Cannot merge without a passing validation record.",
            record.result
        )),
        ValidationResult::Pending => Err(format!(
            "Invariant 6: feature \"{feature_id}\" validation is pending. Cannot merge without a passing validation record.",
        )),
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ValidationStore {
    dir: PathBuf,
}

impl ValidationStore {
    pub fn new(recordings_dir: &std::path::Path) -> Self {
        Self {
            dir: recordings_dir.join("validations"),
        }
    }

    pub fn dir(&self) -> &std::path::Path {
        &self.dir
    }

    pub fn list(&self) -> Result<Vec<ValidationRecord>, String> {
        ValidationRecord::list_all(&self.dir)
    }

    pub fn get(&self, feature_id: &str) -> Option<ValidationRecord> {
        ValidationRecord::load(&self.dir, feature_id)
    }

    pub fn save(&self, record: &ValidationRecord) -> Result<(), String> {
        record.save(&self.dir)
    }

    pub fn assert_validated(&self, feature_id: &str) -> Result<ValidationRecord, String> {
        assert_feature_validated(&self.dir, feature_id)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;

    #[test]
    fn validation_record_round_trip() {
        let dir = std::env::temp_dir().join("osmograph-test-validations");
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();

        let record = ValidationRecord {
            feature_id: "MQ-135-co2".to_string(),
            feature_type: "channel".to_string(),
            dataset_used: "UCI-Gas-Drift".to_string(),
            dataset_hash: "a".repeat(64),
            validation_date: 1_000_000.0,
            result: ValidationResult::Passed,
            validator: "ci".to_string(),
            notes: "Validated on UCI Gas Sensor Array Drift Dataset".to_string(),
        };
        record.save(&dir).unwrap();

        let loaded = ValidationRecord::load(&dir, "MQ-135-co2").unwrap();
        assert_eq!(loaded.feature_id, "MQ-135-co2");
        assert_eq!(loaded.result, ValidationResult::Passed);

        let all = ValidationRecord::list_all(&dir).unwrap();
        assert_eq!(all.len(), 1);

        // Assertion passes for validated feature
        assert_feature_validated(&dir, "MQ-135-co2").unwrap();

        // Assertion fails for unvalidated feature
        let err = assert_feature_validated(&dir, "unknown-feature");
        assert!(err.is_err());
        assert!(err.unwrap_err().contains("Invariant 6"));

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn failed_validation_blocks_merge() {
        let dir = std::env::temp_dir().join("osmograph-test-validations-2");
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();

        let record = ValidationRecord {
            feature_id: "bad-sensor".to_string(),
            feature_type: "channel".to_string(),
            dataset_used: "test".to_string(),
            dataset_hash: "b".repeat(64),
            validation_date: 1_000_000.0,
            result: ValidationResult::Failed,
            validator: "ci".to_string(),
            notes: "did not meet tolerance".to_string(),
        };
        record.save(&dir).unwrap();

        let err = assert_feature_validated(&dir, "bad-sensor");
        assert!(err.is_err());
        assert!(err.unwrap_err().contains("validation failed"));

        let _ = std::fs::remove_dir_all(&dir);
    }
}
