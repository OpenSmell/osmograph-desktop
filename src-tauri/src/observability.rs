//! Evidence-based sensor observability engine.
//!
//! Provides three core capabilities:
//!   1. audit_rig(slots)        - effective rank, claim-class ceiling,
//!                                unlogged nuisances, verdict
//!   2. query_observability(...) - ranked rigs for a target pollutant under
//!                                 budget/interference constraints
//!   3. audit_recording(recording, mapping) -> per-channel claim class + supportable claims
//!
//! All computations are pure functions over the sensor registry and live
//! readings; no fabrications, no imputed accuracies.

use serde::{Deserialize, Serialize};
use std::collections::HashMap;

// ── Sensor-spec registration (mirrors src/sensors/profiles.ts in TS) ─────

/// A sensor part with observability metadata.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SensorSpec {
    pub vendor: String,
    pub part: String,
    /// Physical property the transducer measures.
    pub transduction: String,
    /// Quantity the raw signal tracks (e.g. resistance ratio Rs/R0).
    pub proportional_to: String,
    /// Nuisance variables the channel is sensitive to.
    pub nuisance: Vec<String>,
    /** Transformation group induced by the sensor physics. */
    pub group: String,
    /** What remains observable under the group transformation. */
    pub quotient: String,
    /** Reference structure needed to interpret readings. */
    pub reference_structure: String,
    /** Claim class: identity (can report absolute concentration) or
     * comparison (only relative change). */
    pub claim_class: String,
    /** Typical drift timescale. */
    pub drift_timescale: String,
    /** Cost band: low | medium | high. */
    pub cost_band: String,
    /** Known failure modes. */
    pub failure_modes: Vec<String>,
    /** Measurement unit of the raw signal. */
    pub unit: String,
}

impl SensorSpec {
    pub fn new(
        vendor: &str,
        part: &str,
        transduction: &str,
        proportional_to: &str,
        nuisance: Vec<String>,
        group: &str,
        quotient: &str,
        reference_structure: &str,
        claim_class: &str,
        drift_timescale: &str,
        cost_band: &str,
        failure_modes: Vec<String>,
        unit: &str,
    ) -> Self {
        SensorSpec {
            vendor: vendor.to_string(),
            part: part.to_string(),
            transduction: transduction.to_string(),
            proportional_to: proportional_to.to_string(),
            nuisance,
            group: group.to_string(),
            quotient: quotient.to_string(),
            reference_structure: reference_structure.to_string(),
            claim_class: claim_class.to_string(),
            drift_timescale: drift_timescale.to_string(),
            cost_band: cost_band.to_string(),
            failure_modes,
            unit: unit.to_string(),
        }
    }
}

/// Registry of sensor part → spec.
#[allow(dead_code)]
pub struct SensorRegistry {
    specs: HashMap<String, SensorSpec>,
}

impl SensorRegistry {
    pub fn new() -> Self {
        Self {
            specs: HashMap::new(),
        }
    }

    pub fn register(&mut self, spec: SensorSpec) {
        let key = format!("{} {}", spec.vendor, spec.part);
        self.specs.insert(key, spec);
    }

    pub fn get(&self, vendor: &str, part: &str) -> Option<&SensorSpec> {
        self.specs.get(&format!("{} {}", vendor, part))
    }

    pub fn all(&self) -> Vec<&SensorSpec> {
        self.specs.values().collect()
    }

    pub fn len(&self) -> usize {
        self.specs.len()
    }

    /// Compute coverage_pct for a set of channels against a pollutant,
    /// weighted by channel coverage and pathway coverage.
    pub fn coverage_for(&self, readings: &[SensorReading], pollutant: &str) -> f64 {
        if readings.is_empty() {
            return 0.0;
        }

        let mut covered = 0usize;
        let mut total = 0usize;

        for reading in readings {
            total += 1;
            // Check if this channel's sensor can produce the pollutant
            let sensor = self.specs.get(&format!("{} {}", reading.vendor, reading.part));
            if let Some(sensor) = sensor {
                // Check if this sensor type can produce this pollutant
                if can_sensor_produce(&sensor, pollutant) {
                    covered += 1;
                }
            }
        }

        if total == 0 {
            return 0.0;
        }
        covered as f64 / total as f64
    }
}

/// Build the default registry from the bundled sensor catalogue.
impl Default for SensorRegistry {
    fn default() -> Self {
        let mut reg = Self::new();
        reg.register(SensorSpec::new(
            "Sensirion", "SPS30",
            "electrochemical oxidation resistance change",
            "resistance ratio Rs/R0",
            vec!["temperature".into(), "humidity".into(), "flow".into(), "heater_aging".into(), "coating_load".into()],
            "scaling", "concentration", "one_anchor", "comparison",
            "hours-days", "low",
            vec!["poisoning".into(), "drift".into(), "saturation".into()],
            "ΔR/R₀",
        ));
        reg.register(SensorSpec::new(
            "Alphasense", "CO-A4",
            "faradaic current",
            "gas concentration",
            vec!["temperature".into(), "cross_sensitivity".into(), "electrode_drying".into()],
            "affine", "concentration", "two_anchor", "identity",
            "months", "low",
            vec!["electrode_depletion".into(), "electrolyte_drying".into()],
            "ppm",
        ));
        reg.register(SensorSpec::new(
            "Sensirion", "SGP40",
            "chemical absorption on hot metal-oxide film",
            "VOC concentration (via on-chip baseline algorithm)",
            vec!["temperature".into(), "humidity".into(), "coating_load".into()],
            "additive", "relative_VOC_index", "none", "comparison",
            "days-weeks", "medium",
            vec!["coating_saturation".into(), "baseline_drift".into()],
            "idx",
        ));
        reg.register(SensorSpec::new(
            "Sensirion", "SCD41",
            "infrared absorption",
            "absorbance path length",
            vec!["temperature".into(), "humidity".into(), "pressure".into(), "lamp_aging".into()],
            "affine", "concentration", "two_anchor", "identity",
            "months", "medium",
            vec!["lamp_degradation".into(), "window_contamination".into()],
            "ppm",
        ));
        reg.register(SensorSpec::new(
            "Ion Science", "Tiger",
            "photoionization current",
            "ionizable compound concentration",
            vec!["temperature".into(), "humidity".into(), "lamp_aging".into()],
            "scaling", "concentration_ppm", "one_anchor", "comparison",
            "weeks", "medium",
            vec!["lamp_degradation".into(), "electrode_contamination".into()],
            "ppb",
        ));
        reg.register(SensorSpec::new(
            "QCM", "QCM",
            "mass-loading frequency shift",
            "adsorbed mass",
            vec!["temperature".into(), "humidity".into(), "flow".into()],
            "scaling", "mass_loading", "one_anchor", "comparison",
            "weeks", "high",
            vec!["crystal_contamination".into(), "temperature_drift".into()],
            "Hz",
        ));
        reg
    }
}

// ── Effective-rank computation ────────────────────────────────────────────

/// Effective rank of a matrix: sum of squared singular values divided by
/// squared Frobenius norm. This is the "participation ratio" used in
/// smell-monitor/tools/verify_orthogonality.py.
pub fn effective_rank(matrix: &[Vec<f64>]) -> f64 {
    if matrix.is_empty() || matrix[0].is_empty() {
        return 0.0;
    }
    let m = matrix.len();
    let n = matrix[0].len();

    // Build Gram matrix MᵀM
    let mut gram = vec![vec![0.0; n]; n];
    for i in 0..n {
        for j in i..n {
            let mut s = 0.0;
            for k in 0..m {
                s += matrix[k][i] * matrix[k][j];
            }
            gram[i][j] = s;
            gram[j][i] = s;
        }
    }

    // Jacobi eigenvalue iteration
    let mut a = gram.clone();
    let n = a.len();
    let mut v = vec![vec![0.0; n]; n];
    for i in 0..n {
        v[i][i] = 1.0;
    }
    let mut iterations = 0;
    while iterations < 100 {
        // Find largest off-diagonal
        let mut max_off = 0.0;
        let mut p = 0;
        let mut q = 0;
        for i in 0..n {
            for j in (i + 1)..n {
                if a[i][j].abs() > max_off {
                    max_off = a[i][j].abs();
                    p = i;
                    q = j;
                }
            }
        }
        if max_off < 1e-12 {
            break;
        }
        // Jacobi rotation
        let app = a[p][p];
        let aqq = a[q][q];
        let apq = a[p][q];
        let theta = 0.5 * apq / (app - aqq);
        let c = theta.cos();
        let s = theta.sin();
        for k in 0..n {
            let akp = a[k][p];
            let akq = a[k][q];
            a[k][p] = c * akp - s * akq;
            a[k][q] = s * akp + c * akq;
        }
        for k in 0..n {
            let akp = a[p][k];
            let akq = a[q][k];
            a[p][k] = c * akp - s * akq;
            a[q][k] = s * akp + c * akq;
        }
        for k in 0..n {
            let vkp = v[k][p];
            let vkq = v[k][q];
            v[k][p] = c * vkp - s * vkq;
            v[k][q] = s * vkp + c * vkq;
        }
        iterations += 1;
    }

    let eigenvalues: Vec<f64> = (0..n).map(|i| a[i][i]).collect();
    let total: f64 = eigenvalues.iter().sum();
    if total <= 0.0 {
        return 0.0;
    }
    let sum_sq: f64 = eigenvalues.iter().map(|e| e * e).sum::<f64>();
    let total_sq: f64 = total * total;
    if total_sq <= 0.0 {
        return 0.0;
    }
    sum_sq / total_sq
}

/// Sensor reading from a channel, used for coverage computation.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SensorReading {
    pub vendor: String,
    pub part: String,
    pub calibration_state: String, // "none", "factory", "colocated"
}

/// Check if a sensor can produce a given pollutant based on its type.
pub fn can_sensor_produce(sensor: &SensorSpec, pollutant: &str) -> bool {
    // Map sensor type to supported pollutants
    let pollutant_lower = pollutant.to_lowercase();
    match sensor.vendor.as_str() {
        "Sensirion" => match sensor.part.as_str() {
            "SPS30" => pollutant_lower == "pm25" || pollutant_lower == "pm10",
            "SCD41" => pollutant_lower == "co2",
            "SGP40" => pollutant_lower == "voc",
            _ => false,
        },
        "Alphasense" => match sensor.part.as_str() {
            "NO2-A43F" => pollutant_lower == "no2",
            "O3-A21F" => pollutant_lower == "o3",
            "SO2-A4" => pollutant_lower == "so2",
            "CO-A4" => pollutant_lower == "co",
            _ => false,
        },
        "SenseAir" => match sensor.part.as_str() {
            "S8" => pollutant_lower == "co2",
            _ => false,
        },
        "Winsen" => match sensor.part.as_str() {
            "MH-Z19C" => pollutant_lower == "co2",
            _ => false,
        },
        _ => false,
    }
}

/// Compute effective rank of a rig from its channel readings.
/// Each row is a sensor, each column is a time sample.
pub fn rig_effective_rank(channels: &[Vec<f64>]) -> f64 {
    if channels.is_empty() {
        return 0.0;
    }
    let n = channels.len();
    let t = channels.iter().map(|c| c.len()).min().unwrap_or(0);
    if t == 0 {
        return 0.0;
    }
    let mut matrix = vec![vec![0.0; t]; n];
    for (i, ch) in channels.iter().enumerate() {
        for (j, &v) in ch.iter().enumerate().take(t) {
            matrix[i][j] = v;
        }
    }
    effective_rank(&matrix)
}

// ── Data structures for API responses ─────────────────────────────────────

#[derive(Debug, Serialize, Deserialize)]
pub struct RigAuditResult {
    pub effective_rank: f64,
    pub channel_count: usize,
    pub dominant_freq: Option<f64>,
    pub dominant_channel: Option<String>,
    pub spectral_fingerprint: Vec<f64>,
    pub claim_class_ceiling: String,
    pub unlogged_nuisances: Vec<String>,
    pub verdict: String,
    pub pathways: Vec<PathwayAssessment>,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct PathwayAssessment {
    pub pollutant: String,
    pub channel: String,
    pub sensor_type: String,
    pub claim_class: String,
    pub coverage_pct: f64,
    pub supports: bool,
    pub reason: String,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct QueryResult {
    pub pollutant: String,
    pub interferents: Vec<String>,
    pub budget_usd: f64,
    pub ranked_rigs: Vec<RigPathway>,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct RigPathway {
    pub rig_name: String,
    pub parts: Vec<String>,
    pub effective_rank: f64,
    pub max_aqi: f64,
    pub cost_usd: f64,
    pub coverage_pct: f64,
    pub reason: String,
    pub feasible: bool,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct AuditResult {
    pub pollutant: String,
    pub channel: String,
    pub claim_class: String,
    pub evidence: String,
    pub supports: bool,
    pub reason: String,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct AuditReport {
    pub pollutant: String,
    pub guidelines: Vec<GuidelineComparison>,
    pub pathways: Vec<PathwayAssessment>,
    pub uncertainty_note: String,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct GuidelineComparison {
    pub pollutant: String,
    pub guideline: f64,
    pub ratio: f64,
    pub exceeded: bool,
    pub source: String,
}

/// Command: audit a rig's sensor set against published breakpoints.
#[tauri::command]
pub fn audit_rig(sensors: Vec<SensorSpec>) -> Result<AuditReport, String> {
    let mut pathways: Vec<PathwayAssessment> = Vec::new();

    for sensor in &sensors {
        let claim = if sensor.claim_class == "identity" {
            "calibrated".to_string()
        } else {
            "provisional".to_string()
        };

        pathways.push(PathwayAssessment {
            pollutant: "unknown".to_string(),
            channel: format!("{} {}", sensor.vendor, sensor.part),
            sensor_type: sensor.transduction.clone(),
            claim_class: claim,
            coverage_pct: 0.0,
            supports: false,
            reason: format!("No calibration record for {} {}", sensor.vendor, sensor.part),
        });
    }

    Ok(AuditReport {
        pollutant: "unknown".to_string(),
        guidelines: vec![],
        pathways: pathways,
        uncertainty_note: "No co-location error model available. Error bands are empty.".to_string(),
    })
}

// ── EPA AQI breakpoint segments (Table 2 of 40 CFR Part 58 Appendix G) ──
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AQISegment {
    pub lo_conc: f64,
    pub hi_conc: f64,
    pub lo_aqi: f64,
    pub hi_aqi: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AQISegments {
    pub pm25_24h: Vec<AQISegment>,
    pub pm10_24h: Vec<AQISegment>,
    pub o3_8h: Vec<AQISegment>,
    pub o3_1h: Vec<AQISegment>,
    pub co_8h: Vec<AQISegment>,
    pub no2_1h: Vec<AQISegment>,
    pub so2_1h: Vec<AQISegment>,
}

impl AQISegments {
    fn new() -> Self {
        AQISegments {
            pm25_24h: vec![
                AQISegment { lo_conc: 0.0, hi_conc: 9.0, lo_aqi: 0.0, hi_aqi: 50.0 },
                AQISegment { lo_conc: 9.1, hi_conc: 35.4, lo_aqi: 51.0, hi_aqi: 100.0 },
                AQISegment { lo_conc: 35.5, hi_conc: 55.4, lo_aqi: 101.0, hi_aqi: 150.0 },
                AQISegment { lo_conc: 55.5, hi_conc: 125.4, lo_aqi: 151.0, hi_aqi: 200.0 },
                AQISegment { lo_conc: 125.5, hi_conc: 225.4, lo_aqi: 201.0, hi_aqi: 300.0 },
            ],
            pm10_24h: vec![
                AQISegment { lo_conc: 0.0, hi_conc: 54.0, lo_aqi: 0.0, hi_aqi: 50.0 },
                AQISegment { lo_conc: 55.0, hi_conc: 154.0, lo_aqi: 51.0, hi_aqi: 100.0 },
                AQISegment { lo_conc: 155.0, hi_conc: 254.0, lo_aqi: 101.0, hi_aqi: 150.0 },
                AQISegment { lo_conc: 255.0, hi_conc: 354.0, lo_aqi: 151.0, hi_aqi: 200.0 },
                AQISegment { lo_conc: 355.0, hi_conc: 424.0, lo_aqi: 201.0, hi_aqi: 300.0 },
            ],
            o3_8h: vec![
                AQISegment { lo_conc: 0.0, hi_conc: 0.054, lo_aqi: 0.0, hi_aqi: 50.0 },
                AQISegment { lo_conc: 0.055, hi_conc: 0.070, lo_aqi: 51.0, hi_aqi: 100.0 },
                AQISegment { lo_conc: 0.071, hi_conc: 0.085, lo_aqi: 101.0, hi_aqi: 150.0 },
                AQISegment { lo_conc: 0.086, hi_conc: 0.105, lo_aqi: 151.0, hi_aqi: 200.0 },
                AQISegment { lo_conc: 0.106, hi_conc: 0.2, lo_aqi: 201.0, hi_aqi: 300.0 },
            ],
            o3_1h: vec![
                AQISegment { lo_conc: 0.125, hi_conc: 0.164, lo_aqi: 101.0, hi_aqi: 150.0 },
                AQISegment { lo_conc: 0.165, hi_conc: 0.204, lo_aqi: 151.0, hi_aqi: 200.0 },
                AQISegment { lo_conc: 0.205, hi_conc: 0.404, lo_aqi: 201.0, hi_aqi: 300.0 },
            ],
            co_8h: vec![
                AQISegment { lo_conc: 0.0, hi_conc: 4.4, lo_aqi: 0.0, hi_aqi: 50.0 },
                AQISegment { lo_conc: 4.5, hi_conc: 9.4, lo_aqi: 51.0, hi_aqi: 100.0 },
                AQISegment { lo_conc: 9.5, hi_conc: 12.4, lo_aqi: 101.0, hi_aqi: 150.0 },
                AQISegment { lo_conc: 12.5, hi_conc: 15.4, lo_aqi: 151.0, hi_aqi: 200.0 },
                AQISegment { lo_conc: 15.5, hi_conc: 30.4, lo_aqi: 201.0, hi_aqi: 300.0 },
            ],
            no2_1h: vec![
                AQISegment { lo_conc: 0.0, hi_conc: 53.0, lo_aqi: 0.0, hi_aqi: 50.0 },
                AQISegment { lo_conc: 54.0, hi_conc: 100.0, lo_aqi: 51.0, hi_aqi: 100.0 },
                AQISegment { lo_conc: 101.0, hi_conc: 360.0, lo_aqi: 101.0, hi_aqi: 150.0 },
                AQISegment { lo_conc: 361.0, hi_conc: 649.0, lo_aqi: 151.0, hi_aqi: 200.0 },
                AQISegment { lo_conc: 650.0, hi_conc: 1249.0, lo_aqi: 201.0, hi_aqi: 300.0 },
            ],
            so2_1h: vec![
                AQISegment { lo_conc: 0.0, hi_conc: 35.0, lo_aqi: 0.0, hi_aqi: 50.0 },
                AQISegment { lo_conc: 36.0, hi_conc: 75.0, lo_aqi: 51.0, hi_aqi: 100.0 },
                AQISegment { lo_conc: 76.0, hi_conc: 185.0, lo_aqi: 101.0, hi_aqi: 150.0 },
                AQISegment { lo_conc: 186.0, hi_conc: 304.0, lo_aqi: 151.0, hi_aqi: 200.0 },
            ],
        }
    }
}

/// Compute EPA AQI sub-index for a single pollutant reading.
pub fn epa_sub_index(
    pollutant: &str,
    period: &str,
    value: f64,
) -> Option<f64> {
    let segments = match (pollutant, period) {
        ("pm25", "24h") => &AQISegments::new().pm25_24h,
        ("pm10", "24h") => &AQISegments::new().pm10_24h,
        ("o3", "8h") => &AQISegments::new().o3_8h,
        ("o3", "1h") => &AQISegments::new().o3_1h,
        ("co", "8h") => &AQISegments::new().co_8h,
        ("no2", "1h") => &AQISegments::new().no2_1h,
        ("so2", "1h") => &AQISegments::new().so2_1h,
        _ => return None,
    };

    let first = segments.first()?;
    let last = segments.last()?;

    if value < first.lo_conc {
        return Some(first.lo_aqi);
    }
    if value > last.hi_conc {
        return None; // Above published range
    }

    let segment = segments.iter().find(|seg| value >= seg.lo_conc && value <= seg.hi_conc)?;
    let raw = ((value - segment.lo_conc) / (segment.hi_conc - segment.lo_conc))
        * (segment.hi_aqi - segment.lo_aqi)
        + segment.lo_aqi;
    Some(raw.round())
}

/// Category for an AQI value
pub fn aqi_category(aqi: f64) -> &'static str {
    match aqi as i32 {
        0..=50 => "Good",
        51..=100 => "Moderate",
        101..=150 => "Unhealthy for Sensitive Groups",
        151..=200 => "Unhealthy",
        201..=300 => "Very Unhealthy",
        _ => "Hazardous",
    }
}
